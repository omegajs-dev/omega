/**
 * Test: POST /omega/background-jobs, the one route by which a page starts a brand's job with no
 * route of the brand's. Only a job whose file says so (`fromPage`) starts here, its data is checked by
 * its schema as a route's is, and each start counts what the file names.
 *
 * Each case is a whole request to a backend of its own (_request-lines.js), whose functions folder
 * holds the case's jobs and their schemas. No trigger answers what it stores.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { describe, test, writeTree } = require('@omega.js/backend/test');
const { loadJob } = require('../../dist/omega/libraries/load-handler.js');
const { ownBackend, assertNoneHolds, assertRequestLineHolds } = require('../lib/_request-lines.js');
const { jobFile, readBack, runEvent, personOf, usedTimes, numbersOf, CONFIG } = require('../lib/_jobs-lane.js');

const ROUTE = '/omega/background-jobs';
const KEY = 'key-of-ada';
const VISITOR = '203.0.113.9';

const SCHEMA = `export default () => ({ topic: { type: 'string', required: true, max: 300 } });\n`;
// A title omega trims, a text it leaves as it was written, and a table
const LETTER = `export default () => ({ title: { type: 'string' }, text: { type: 'string', trim: false }, table: { type: 'array' } });\n`;

/**
 * A backend with four jobs: two a person may start, one a visitor may too, and one no page may.
 * @returns {Promise<object>} ownBackend's answer, with `start(name, data, options)`, one request to the
 *   route, signed in as Ada unless `key` is null, `jobs()`, every stored one, each value read back, and
 *   `used()`, Ada's essays
 */
async function backend(t, { essays = 0 } = {}) {
  const own = await ownBackend(t, {
    docs: { 'users/ada': personOf('ada', { api: { clientId: 'client-of-ada', privateKey: KEY }, ...usedTimes('essays', essays) }) },
    config: CONFIG,
  });
  own.omega.cwd = path.join(writeTree({
    'dist/jobs/essay.js': jobFile('essay', { fromPage: { feature: 'essays' } }),
    'dist/jobs/open.js': jobFile('open', { fromPage: { feature: 'essays', visitors: true } }),
    'dist/jobs/letter.js': jobFile('letter', { fromPage: {} }),
    'dist/jobs/private.js': jobFile('private'),
    'dist/schemas/jobs/letter/post.js': LETTER,
    'dist/schemas/jobs/essay/post.js': SCHEMA,
    'dist/schemas/jobs/open/post.js': SCHEMA,
    'dist/schemas/jobs/private/post.js': SCHEMA,
  }, 'omega-jobs-route-'), 'dist');

  return {
    ...own,
    start: (name, data, { key = KEY } = {}) => own.ask({ path: ROUTE, method: 'POST', body: { name, data }, key }),
    jobs: async () => [...await own.all()].filter(([docPath]) => docPath.startsWith('background-jobs/')).map(([, job]) => readBack(job)),
    used: async () => numbersOf((await own.read('users/ada')).usage.essays),
  };
}

/** That a request was refused with this status and these words, and stored and counted nothing. */
async function assertRefused(lane, { status, text }, code, words, { essays = 0 } = {}) {
  assert.strictEqual(status, code, text);
  assert.ok(text.includes(words), `${text} says ${words}`);
  assert.deepStrictEqual(await lane.jobs(), []);
  assert.deepStrictEqual(await lane.used(), [essays, essays, essays]);
}

describe('starting a background job from a page', () => {
  test('answers the id of a job that is the caller\'s, and counts what the file names once', async (t) => {
    const lane = await backend(t);

    const { status, text } = await lane.start('essay', { topic: 'Bees' });

    assert.strictEqual(status, 200, text);
    const [{ id, name, owner, data }] = await lane.jobs();
    assert.deepStrictEqual(JSON.parse(text), { job: id });
    assert.deepStrictEqual({ name, owner, data }, { name: 'essay', owner: 'ada', data: { topic: 'Bees' } });
    assert.deepStrictEqual(await lane.used(), [1, 1, 1]);
  });

  test('is the same 404 for a job no page may start and for a name with no file', async (t) => {
    const lane = await backend(t);

    // `private` is there, and nothing in its answer may tell
    for (const name of ['private', 'nothing']) await assertRefused(lane, await lane.start(name, { topic: 'Bees' }), 404, `No job named ${name}`);

    const [one, other] = [(await lane.start('private', {})).text, (await lane.start('nothing', {})).text];
    const told = (text, name) => text.replace(name, '<name>').replace(/\(.*\)$/, '(<request>)');
    assert.strictEqual(told(one, 'private'), told(other, 'nothing'));
  });

  test('is a 401 for somebody who is not signed in', async (t) => {
    const lane = await backend(t);

    const { status, text } = await lane.start('essay', { topic: 'Bees' }, { key: null });

    assert.strictEqual(status, 401, text);
    assert.deepStrictEqual(await lane.jobs(), []);
  });

  test('that is open to visitors counts a visitor\'s start on their address', async (t) => {
    const lane = await backend(t);

    const { status, text } = await lane.start('open', { topic: 'Bees' }, { key: null });

    assert.strictEqual(status, 200, text);
    const [{ id, owner }] = await lane.jobs();
    assert.deepStrictEqual([JSON.parse(text), owner], [{ job: id }, null]);
    assert.deepStrictEqual(numbersOf((await lane.read(`usage/${VISITOR}`)).essays), [1, 1, 1]);
  });

  test('with data its schema refuses is the 400 of a route', async (t) => {
    const lane = await backend(t);

    await assertRefused(lane, await lane.start('essay', { topic: ['Bees'] }), 400, 'topic');
    await assertRefused(lane, await lane.start('essay', {}), 400, 'topic');
  });

  test('trims a text as a route does, and leaves one alone whose field says `trim: false`', async (t) => {
    const lane = await backend(t);

    const { status, text } = await lane.start('letter', { title: '\n  To Ben ', text: '\n\n  Dear Ben,\nbees dance. \n' });

    assert.strictEqual(status, 200, text);
    const [{ data }] = await lane.jobs();
    assert.deepStrictEqual([data.title, data.text], ['To Ben', '\n\n  Dear Ben,\nbees dance. \n']);
  });

  test('takes a table in to the job\'s file, and the file\'s own out to the page', async (t) => {
    const lane = await backend(t);
    const table = [['Bees', 3], ['Ants', 4]];
    lane.omega.work = { letter: async ({ data }) => ({ had: data.table }) };

    const { status, text } = await lane.start('letter', { table });
    assert.strictEqual(status, 200, text);
    await runEvent(lane.omega, await lane.admin.firestore().doc(`background-jobs/${JSON.parse(text).job}`).get());

    const [{ status: ended, result }] = await lane.jobs();
    assert.deepStrictEqual([ended, result], ['completed', { had: table }]);
  });

  test('with the limit spent is the 429 of the counter', async (t) => {
    const lane = await backend(t, { essays: 4 });

    await assertRefused(lane, await lane.start('essay', { topic: 'Bees' }), 429, 'You have used all 4 of your Essays this month', { essays: 4 });
  });

  test('says in its line which fields came, and no line holds a value of the data', async (t) => {
    const lane = await backend(t);

    const { status, lines } = await lane.start('essay', { topic: 'tangerine' });

    assert.strictEqual(status, 200, 'the premise');
    assertRequestLineHolds(lines, ['name', 'data']);
    assertNoneHolds(lines, ['tangerine']);
  });
});

describe('the file of a job that is open to visitors', () => {
  test('is refused by name when it counts nothing, since nothing else limits them', () => {
    const tree = writeTree({ 'open.js': jobFile('open', { fromPage: { visitors: true } }) }, 'omega-jobs-open-');

    assert.throws(() => loadJob(path.join(tree, 'open.js')), { message: /open\.js: fromPage with visitors needs a feature, since nothing else limits them$/ });
  });
});
