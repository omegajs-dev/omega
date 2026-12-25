/**
 * `change`, the one function a step changes an outside service through: what it
 * answers, what it prints and what it puts on the runner's list, for each way a
 * change can end. What the runner makes of that list is service-runner.test.js's.
 */
const assert = require('node:assert/strict');
const { describe, test, captureConsole } = require('@omega.js/devkit/test');
const { stripVTControlCharacters } = require('node:util');

const { errorWithCode } = require('@omega.js/client/modules/error-with-code.js');
const { stopError } = require('@omega.js/devkit/stop-signals');
const { CONSENT_REQUIRED } = require('../../../src/lib/google-auth.js');
const { change, tellFailure } = require('../../../src/lib/change.js');
const { apiError, unconfirmedInbox } = require('../../lib/edge-fixture.js');

const WHAT = 'create A www.brand.com';
const REFUSED = 'Cloudflare API Error: [{"code":10000,"message":"Authentication error"}]';

const refused = () => { throw apiError([{ code: 10000, message: 'Authentication error' }], 403); };

/** One change of a step, on a run with `options`: its answer, the runner's list and what was printed. */
async function run(t, spec, options = {}) {
  const lines = captureConsole(t, ['log', 'warn', 'error']);
  const context = { options, changes: [] };

  const result = await change(context, { what: WHAT, ...spec });

  return {
    result,
    changes: context.changes,
    listed: context.changes.map(({ what, status }) => [status, what]),
    printed: stripVTControlCharacters(lines.join('\n')),
    lines,
  };
}

describe('change', () => {
  test('a write that went through answers what it gave, prints one line and is on the list as made', async (t) => {
    const { result, listed, lines, printed } = await run(t, { write: async () => ({ id: 'r1' }) });

    assert.deepStrictEqual(result, { answer: { id: 'r1' } });
    assert.deepStrictEqual(listed, [['made', WHAT]]);
    assert.strictEqual(lines.length, 1, printed);
    assert.ok(printed.includes(WHAT), printed);
  });

  test('a dry run says what it would do, writes nothing, and is on the list as planned', async (t) => {
    const writes = [];

    const { result, listed, printed } = await run(t, { write: async () => { writes.push(WHAT); } }, { dryRun: true });

    assert.strictEqual(result, null);
    assert.deepStrictEqual(writes, []);
    assert.deepStrictEqual(listed, [['planned', WHAT]]);
    assert.ok(printed.includes(`Dry run: would ${WHAT}`), printed);
  });

  test('a refused write answers null, prints the reason with what to do by hand under it, and is on the list as failed', async (t) => {
    const { result, listed, changes, printed } = await run(t, { write: refused, help: 'Add the DNS permission to the token' });

    assert.strictEqual(result, null);
    assert.deepStrictEqual(listed, [['failed', WHAT]]);
    assert.strictEqual(changes[0].reason, REFUSED);
    const said = printed.indexOf(`✗ Could not ${WHAT}: ${REFUSED}`);
    assert.notStrictEqual(said, -1, printed);
    assert.ok(printed.indexOf('Add the DNS permission to the token') > said, printed);
  });

  test('an answer the step does not know is a failure', async (t) => {
    const { result, listed } = await run(t, { write: refused, known: () => undefined });

    assert.strictEqual(result, null);
    assert.deepStrictEqual(listed, [['failed', WHAT]]);
  });

  test('a thing that is there already counts as made, so what builds on it runs', async (t) => {
    const { result, listed, printed } = await run(t, { write: refused, known: (error) => error.status === 403 });

    assert.ok(result, 'the step reads a change that was made');
    assert.ok('answer' in result);
    assert.deepStrictEqual(listed, [['made', WHAT]]);
    assert.doesNotMatch(printed, /Could not/);
  });

  test('a write someone must act for first answers null and waits, with the reason and what to do by hand', async (t) => {
    const { result, listed, changes, printed } = await run(t, {
      write: unconfirmedInbox,
      known: (error) => (error.errors[0].code === 2054 ? 'the inbox is not confirmed yet' : undefined),
      help: 'Open the mail Cloudflare sent there',
    });

    assert.strictEqual(result, null);
    assert.deepStrictEqual(listed, [['waiting', WHAT]]);
    assert.strictEqual(changes[0].reason, 'the inbox is not confirmed yet');
    assert.ok(printed.includes('the inbox is not confirmed yet'), printed);
    assert.ok(printed.includes('Open the mail Cloudflare sent there'), printed);
    assert.doesNotMatch(printed, /Could not/);
  });

  for (const [label, error] of [
    ['a stop of the run', stopError('SIGINT')],
    ['Google\'s "sign in first"', errorWithCode('Google consent required (scopes: cloud-platform)', CONSENT_REQUIRED)],
  ]) {
    test(`${label} is passed on as it is, and is no refused change`, async (t) => {
      captureConsole(t, ['log', 'warn', 'error']);
      const context = { options: {}, changes: [] };

      await assert.rejects(
        change(context, { what: WHAT, write: async () => { throw error; }, known: () => true }),
        (thrown) => thrown === error,
      );
      assert.deepStrictEqual(context.changes, []);
    });
  }

  test('tellFailure prints the whole reason, and answers its first line for the summary', (t) => {
    const lines = captureConsole(t, ['log', 'warn', 'error']);

    const told = tellFailure(new Error('The caller does not have permission\n      → acting Google identity: owner@example.com'), 'grant the role');

    assert.strictEqual(told, 'The caller does not have permission');
    const printed = stripVTControlCharacters(lines.join('\n'));
    assert.ok(printed.includes('✗ Could not grant the role: The caller does not have permission'), printed);
    assert.ok(printed.includes('acting Google identity: owner@example.com'), printed);
  });
});
