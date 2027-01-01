/**
 * Test: the copy of a person's data, from their request to its end. The nightly job starts a
 * background job for a request that is 14 days old, which writes everything of the person's into
 * one private file, page by page, and mails them that it is ready. 30 days after that the nightly
 * job removes the file.
 *
 * The real nightly job and omega's own `data-copy`, over a project and a bucket of each case's
 * own on the emulators (_jobs-lane.js). No function of the run answers its documents, so a case
 * decides when a copy is made. What stands in a copy: test/user/person-copy.test.js.
 */
const assert = require('node:assert/strict');
const { Writable } = require('node:stream');
const { finished } = require('node:stream/promises');
const { describe, test, captureConsole, happensWithin } = require('@omega.js/backend/test');
const { stamp } = require('@omega.js/client/modules/stamp.js');
const Context = require('../../dist/omega/context.js');
const Email = require('../../dist/omega/libraries/email/index.js');
const { loadHandler } = require('../../dist/omega/libraries/load-handler.js');
const { writeCopy } = require('../../dist/omega/libraries/person/copy.js');
const { erasePerson } = require('../../dist/omega/libraries/person/erase.js');
const capture = require('../../dist/test/utils/email-capture.js');
const { failWrites } = require('../lib/_firestore-faults.js');
const { jobsLane, personOf, MINUTE } = require('../lib/_jobs-lane.js');
const { hrefOf } = require('../lib/_mail-links.js');
const { render, ownContext } = require('../lib/_own-omega.js');
const { recordingResponse } = require('../lib/_route-harness.js');

const nightly = loadHandler(require.resolve('../../dist/omega/events/cron/daily/data-requests.js'));
const deleteAccount = loadHandler(require.resolve('../../dist/omega/routes/user/delete.js'));

const DAY = 24 * 60 * MINUTE;
const REQUEST = 'data-requests/r';
const FILE = 'owner/ada/data-requests/r.json';

const daysAgo = (days) => stamp(Math.floor((Date.now() - (days * DAY)) / 1000));

/** A request for one's data that was made this many days ago and waits. */
const waiting = (days) => ({ owner: 'ada', status: 'pending', reason: '', downloads: 0, file: null, metadata: { created: daysAgo(days), updated: daysAgo(days), completed: { timestamp: null, timestampUNIX: 0 } } });

/** One whose file has been ready for this many days: its 14 days, and half a day until the night. */
const ready = (owner, id, days) => ({
  ...waiting(days + 14.5), owner, status: 'completed', file: { path: `owner/${owner}/data-requests/${id}.json`, size: 2 }, metadata: { created: daysAgo(days + 14.5), updated: daysAgo(days), completed: daysAgo(days) },
});

/** This many documents of Ada's in one collection, by path. */
const manyOf = (collection, count, dataOf = () => ({})) => Object.fromEntries(Array.from({ length: count }, (_, at) => [`${collection}/${at}`, { owner: 'ada', ...dataOf(at) }]));

const idsOf = (documents) => documents.map(({ id }) => id).sort();

/**
 * A project of the case's own, and its nights.
 * @param {object} t - The case
 * @param {object} [options] - jobsLane's own
 * @returns {Promise<object>} jobsLane's answer, and the calls documented on each below
 */
async function copyLane(t, { docs = {}, people = ['ada'], ...options } = {}) {
  const records = Object.fromEntries(people.map((uid) => [`users/${uid}`, personOf(uid, { owner: uid, flags: { signupProcessed: true } })]));
  const lane = await jobsLane(t, { bucket: true, files: {}, people, docs: { ...records, ...docs }, ...options });
  const written = captureConsole(t, ['log', 'warn', 'error'], { raw: true });

  return Object.assign(lane, {
    /** The nightly job alone. */
    nightly: () => nightly({ ctx: new Context(lane.omega), omega: lane.omega, context: {} }),

    /** The jobs that wait, by id. */
    waiting: async () => (await lane.jobs()).filter(({ status }) => status === 'pending').map(({ id }) => id),

    /** The nightly job, and each background job it leaves waiting. */
    async night() {
      await lane.nightly();
      for (const id of await lane.waiting()) await lane.deliver(id);
    },

    request: () => lane.read(REQUEST),

    /** The bytes of the file that Ada's request names. */
    async file() {
      const { file } = await lane.request();
      assert.ok(file, 'the request names its file');

      return (await lane.bucket().file(file.path).download())[0];
    },

    /** The error lines so far, as one text. */
    errors: () => written.error.map((args) => args.map(render).join(' ')).join('\n'),

    /** The subject of each mail so far that calls a copy ready. */
    toldReady: () => capture.readCaptured(lane.omega).map(({ subject }) => subject).filter((subject) => subject.startsWith('Your data is ready')),
  });
}

/**
 * Ask about each read of a project on its way to Firestore: a query, or documents by their paths.
 * @param {object} admin - The case's own admin
 * @param {function({ isQuery: boolean, collection: string, most: number|undefined }): Promise<string|void>|string|void} ask -
 *   Awaited before the read goes out, `most` the documents it can bring. What it answers is Firestore's refusal of it
 */
function onReads(admin, ask) {
  const db = admin.firestore();
  const send = db.requestStream.bind(db);
  // Google's own code of a read it does not allow, which no client tries again
  const PERMISSION_DENIED = 7;
  const readOf = {
    runQuery: ({ structuredQuery: { from: [{ collectionId }], limit } }) => ({ isQuery: true, collection: collectionId, most: limit?.value }),
    batchGetDocuments: ({ documents }) => ({ isQuery: false, collection: documents[0].split('/').at(-2), most: documents.length }),
  };

  db.requestStream = async (method, bidirectional, request, ...rest) => {
    const refusal = Object.hasOwn(readOf, method) && await ask(readOf[method](request));
    if (refusal) throw Object.assign(new Error(refusal), { code: PERMISSION_DENIED });

    return send(method, bidirectional, request, ...rest);
  };
}

/** The same for each query for essays alone. The suite's own looks at a project read by path. */
const onEssays = (admin, ask) => onReads(admin, ({ isQuery, collection }) => (isQuery && collection === 'essays' ? ask() : undefined));

describe('the copy a person has asked for', () => {
  test('is made after 14 days: one private file with their documents of every collection, and the request says that it is ready', async (t) => {
    const lane = await copyLane(t, {
      docs: {
        [REQUEST]: waiting(15),
        'essays/a': { owner: 'ada', title: 'Bees' }, 'essays/b': { owner: 'ben', title: 'Wasps' },
        'payments-orders/o': { owner: 'ada', type: 'one-time' },
        'chats/a': { owner: 'ada' }, 'chats/a/messages/b': { text: 'Hello' },
      },
    });
    const { timestampUNIX: evening } = stamp();

    await lane.night();

    const { status, file, metadata } = await lane.request();
    const bytes = await lane.file();
    assert.deepStrictEqual({ status, file }, { status: 'completed', file: { path: FILE, size: bytes.length } });
    assert.ok(metadata.completed.timestampUNIX >= evening, 'the moment the file was ready');
    assert.deepStrictEqual((await lane.jobs()).map(({ name, owner, result }) => ({ name, owner, result })), [{ name: 'data-copy', owner: 'ada', result: { size: bytes.length } }]);

    const copy = JSON.parse(bytes);
    assert.deepStrictEqual(
      { essays: copy.essays, orders: copy['payments-orders'], chats: copy.chats, messages: copy['chats/a/messages'], people: idsOf(copy.users) },
      { essays: [{ owner: 'ada', title: 'Bees', id: 'a' }], orders: [{ owner: 'ada', type: 'one-time', id: 'o' }], chats: [{ owner: 'ada', id: 'a' }], messages: [{ text: 'Hello', id: 'b' }], people: ['ada'] },
    );
  });

  test('holds all of 1,200 documents in one collection, three in another and 120 below one of those, read 50 at a time', async (t) => {
    const essays = manyOf('essays', 1200);
    const chats = manyOf('chats', 3);
    const messages = manyOf('chats/0/messages', 120);
    const lane = await copyLane(t, { docs: { [REQUEST]: waiting(15), ...essays, ...chats, ...messages } });
    await lane.nightly();
    const reads = [];
    onReads(lane.admin, (read) => { reads.push(read); });

    for (const id of await lane.waiting()) await lane.deliver(id);

    const copy = JSON.parse(await lane.file());
    const pathsOf = (collection) => idsOf(copy[collection]).map((id) => `${collection}/${id}`);
    assert.deepStrictEqual(['essays', 'chats', 'chats/0/messages'].map(pathsOf), [essays, chats, messages].map((docs) => Object.keys(docs).sort()));
    // A document has 1 MB at most, and the function that makes the copy 512 MB
    assert.deepStrictEqual(reads.filter(({ most }) => !(most <= 50)), [], 'no read asks for more, or for all there is');
  });

  test('is never more than one page in memory: while the storage has not taken a page, the next one is not asked for', async (t) => {
    const lane = await copyLane(t, { docs: manyOf('essays', 501) });
    const storage = Promise.withResolvers();
    const chunks = [];
    const stream = new Writable({
      highWaterMark: 1,
      write(chunk, encoding, done) {
        chunks.push(chunk);
        storage.promise.then(() => done());
      },
    });
    let pages = 0;
    onEssays(lane.admin, () => { pages += 1; });

    const copying = writeCopy({ ctx: new Context(lane.omega), omega: lane.omega, uid: 'ada', stream });
    const asksOn = await happensWithin(t, () => assert.ok(pages > 1), { timeout: 750, interval: 1 });
    storage.resolve();
    await copying;
    // Whoever ends it, all is in it by now
    if (!stream.writableEnded) stream.end();
    await finished(stream);

    assert.strictEqual(asksOn, false, `${pages} pages were asked for`);
    assert.strictEqual(JSON.parse(Buffer.concat(chunks)).essays.length, 501, 'it went on once the storage did');
  });

  test('is whole when it is bigger than the 32 MB one answer of a function can hold', async (t) => {
    const textOf = (id) => `${id} `.repeat(300 * 1000);
    const lane = await copyLane(t, { docs: { [REQUEST]: waiting(15), ...manyOf('essays', 60, (at) => ({ text: textOf(at) })) } });

    await lane.night();

    const bytes = await lane.file();
    const { essays } = JSON.parse(bytes);
    assert.ok(bytes.length > 32 * 1024 * 1024, `the premise: it has ${bytes.length} bytes`);
    assert.strictEqual((await lane.request()).file.size, bytes.length);
    assert.strictEqual(essays.length, 60);
    assert.deepStrictEqual(idsOf(essays.filter(({ id, text }) => text !== textOf(id))), [], 'each document as it is stored');
  });

  test('waits its 14 days: on the 13th no job starts', async (t) => {
    const docs = { [REQUEST]: waiting(13) };
    const lane = await copyLane(t, { docs });

    await lane.nightly();

    assert.deepStrictEqual([await lane.jobs(), await lane.request()], [[], docs[REQUEST]]);
  });

  test('is made for a request that has waited 60 days', async (t) => {
    const lane = await copyLane(t, { docs: { [REQUEST]: waiting(60) } });

    await lane.night();

    assert.strictEqual((await lane.request()).status, 'completed');
    assert.deepStrictEqual(await lane.kept(), [FILE]);
  });

  test('is made once, and stays whole, when the nightly job was started twice', async (t) => {
    const lane = await copyLane(t, { docs: { [REQUEST]: waiting(15), 'essays/a': { owner: 'ada' } } });
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    await lane.nightly();
    await lane.nightly();
    const [first, ...rest] = await lane.waiting();

    await lane.deliver(first);
    const { metadata: { completed } } = await lane.request();
    t.mock.timers.setTime(Date.now() + (5 * MINUTE));
    for (const id of rest) await lane.deliver(id);

    const { status, metadata } = await lane.request();
    assert.deepStrictEqual({ status, completed: metadata.completed }, { status: 'completed', completed }, 'its 30 days count from the first');
    assert.deepStrictEqual(idsOf(JSON.parse(await lane.file()).essays), ['a']);
  });
});

describe('a copy that fails', () => {
  // What goes wrong while it is made, until `mend()`: each has something of the person's written already
  const FAULTS = {
    'on a query half way': (t, { admin }) => {
      let isLocked = true;
      onEssays(admin, () => (isLocked ? 'the essays are locked' : undefined));

      return { why: 'the essays are locked', mend: () => { isLocked = false; } };
    },
    // An account that is not there is no such failure: the copy says so in its place
    'on Firebase, which cannot tell of the sign-in': (t, { admin }) => {
      const { mock } = t.mock.method(admin.auth(), 'getUser', async () => { throw Object.assign(new Error('the sign-ins are out of reach'), { code: 'auth/internal-error' }); });

      return { why: 'the sign-ins are out of reach', mend: () => mock.restore() };
    },
  };

  for (const [what, breakIt] of Object.entries(FAULTS)) {
    test(`${what} is not ready, the log says why, and the next night makes it`, async (t) => {
      const lane = await copyLane(t, { docs: { [REQUEST]: waiting(15), 'chats/a': { owner: 'ada' }, 'essays/a': { owner: 'ada' } } });
      const { why, mend } = breakIt(t, lane);

      await lane.night();

      const { status, file } = await lane.request();
      assert.deepStrictEqual({ status, file }, { status: 'pending', file: null });
      assert.deepStrictEqual(await lane.kept(), [], 'no half of it lies there');
      assert.ok(lane.errors().includes(why), lane.errors());

      mend();
      await lane.night();

      assert.strictEqual((await lane.request()).status, 'completed');
      const { chats, essays } = JSON.parse(await lane.file());
      assert.deepStrictEqual([idsOf(chats), idsOf(essays)], [['a'], ['a']]);
    });
  }

  test('to start stops no other of that night: the next person\'s is made, and one that is over ends', async (t) => {
    const lane = await copyLane(t, {
      people: ['ada', 'ben', 'cem'], docs: { [REQUEST]: waiting(15), 'data-requests/s': { ...waiting(15), owner: 'ben' }, 'data-requests/t': ready('cem', 't', 31) },
    });
    failWrites(lane.admin, (docPath, data) => docPath.startsWith('background-jobs/') && data?.owner === 'ada');

    await lane.night();

    const statuses = await Promise.all(['r', 's', 't'].map(async (id) => (await lane.read(`data-requests/${id}`)).status));
    assert.deepStrictEqual(statuses, ['pending', 'completed', 'expired']);
  });

  test('for want of a bucket leaves the request waiting, and the log names the command that makes one', async (t) => {
    const lane = await copyLane(t, { bucket: false, docs: { [REQUEST]: waiting(15) } });

    await lane.night();

    assert.strictEqual((await lane.request()).status, 'pending');
    assert.ok(lane.errors().includes('The project has no storage bucket: run npx omega manage'), lane.errors());
  });
});

describe('a copy nobody waits for any more', () => {
  const ENDS = {
    'its request was withdrawn': ({ admin }) => admin.firestore().doc(REQUEST).delete(),
    'its account was deleted': async ({ admin, omega }) => {
      await admin.auth().deleteUser('ada');
      await erasePerson({ ctx: new Context(omega), omega, uid: 'ada' });
    },
    'its person asked for the deletion of their account': async ({ omega, read }) => {
      const { ctx } = ownContext(omega, { req: { method: 'DELETE', headers: {}, query: {}, body: {} }, res: recordingResponse() }, { user: await read('users/ada') });
      await deleteAccount({ ctx, omega, user: ctx.user, data: { uid: 'ada', reason: '' } });
    },
  };

  for (const [what, end] of Object.entries(ENDS)) {
    test(`leaves no file when ${what} while it was written, and nobody is told that it is ready, nor does a later night make one`, async (t) => {
      const lane = await copyLane(t, { docs: { [REQUEST]: waiting(15), 'chats/a': { owner: 'ada' }, 'essays/a': { owner: 'ada' } } });
      let ended = null;
      onEssays(lane.admin, async () => {
        if (ended) return;
        // Once: a deletion asks for the essays too
        ended = 'half way';
        await end(lane);
      });

      await lane.night();

      assert.strictEqual(ended, 'half way', 'the premise');
      assert.deepStrictEqual([await lane.kept(), await lane.request()], [[], undefined]);
      await lane.night();
      assert.deepStrictEqual([await lane.kept(), lane.toldReady()], [[], []]);
    });
  }
});

describe('the mail that a copy is ready', () => {
  test('goes out once, though two jobs of the request end at the same moment. It leads to the account page, and holds none of the data and no link to the file', async (t) => {
    const { send } = Email.prototype;
    const mails = [];
    // Heard on its way: the capture keeps the first words of a mail, and no address of a link
    t.mock.method(Email.prototype, 'send', async function (settings) {
      const result = await send.call(this, settings);
      mails.push(result.options);

      return result;
    });
    const lane = await copyLane(t, { docs: { [REQUEST]: waiting(15), 'essays/a': { owner: 'ada', title: 'Of bees and wasps' } } });
    await lane.nightly();
    await lane.nightly();
    const jobs = await lane.waiting();

    await Promise.all(jobs.map((id) => lane.deliver(id)));

    assert.strictEqual(jobs.length, 2, 'the premise');
    assert.strictEqual((await lane.request()).status, 'completed');
    assert.deepStrictEqual(mails.map(({ to, subject }) => ({ to: to.map(({ email }) => email), subject })), [{ to: ['ada@example.com'], subject: 'Your data is ready #r' }]);
    const [{ content: [{ value: html }] }] = mails;
    const { pathname, hash } = new URL(hrefOf(html, 'Open my account'));
    assert.deepStrictEqual({ pathname, hash }, { pathname: '/dashboard/account', hash: '#data-request' });
    assert.deepStrictEqual(['Of bees and wasps', 'owner/ada', 'owner%2Fada', lane.bucket().name].filter((words) => html.includes(words)), []);
  });

  test('that fails takes nothing back: the copy is there to be fetched, and the log says why no mail went out', async (t) => {
    t.mock.method(Email.prototype, 'send', async () => { throw new Error('the mail service is down'); });
    const lane = await copyLane(t, { docs: { [REQUEST]: waiting(15) } });

    await lane.night();

    assert.deepStrictEqual([(await lane.request()).status, await lane.kept()], ['completed', [FILE]]);
    assert.ok(lane.errors().includes('the mail service is down'), lane.errors());
  });
});

describe('the 30 days of a copy', () => {
  const OWN = { 'data-requests/r': ready('ada', 'r', 31) };

  test('end on the 31st with its file gone and the request expired. On the 29th both stay', async (t) => {
    const bens = ready('ben', 's', 29);
    const lane = await copyLane(t, { people: ['ada', 'ben'], docs: { ...OWN, 'data-requests/s': bens } });
    for (const file of [FILE, bens.file.path]) await lane.bucket().file(file).save('{}');

    await lane.nightly();

    assert.strictEqual((await lane.request()).status, 'expired');
    assert.deepStrictEqual(await lane.read('data-requests/s'), bens);
    assert.deepStrictEqual(await lane.kept(), [bens.file.path]);
  });

  test('go on while its file cannot be deleted, and the next night tries again', async (t) => {
    const lane = await copyLane(t, { docs: OWN });
    await lane.bucket().file(FILE).save('{}');
    // The storage emulator refuses its admin nothing. Every way to delete a file comes to this one call
    const { mock } = t.mock.method(Object.getPrototypeOf(lane.bucket().file(FILE)), 'delete', async () => { throw new Error('the storage is locked'); });

    await lane.nightly();
    const refused = { asked: mock.callCount() > 0, status: (await lane.request()).status };
    mock.restore();
    await lane.nightly();

    assert.deepStrictEqual(refused, { asked: true, status: 'completed' });
    assert.deepStrictEqual([(await lane.request()).status, await lane.kept()], ['expired', []]);
  });

  test('end all the same when its file is gone already', async (t) => {
    const lane = await copyLane(t, { docs: OWN });

    await lane.nightly();

    assert.strictEqual((await lane.request()).status, 'expired');
  });
});
