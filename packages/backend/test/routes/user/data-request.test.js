/**
 * Test: /user/data-request and its download. The download answers a short link to the file the
 * nightly job has made, to the person it belongs to alone. No request stands beside a deletion of
 * the account that waits. Each of the three calls that mail answers once its mail is out, a mail
 * that fails refuses none of them, and no text the person wrote is a link in it: the mail goes to
 * an address nobody has proved to be theirs.
 *
 * The real routes on a real instance, over a project and a bucket of the case's own on the
 * emulators. Each mail runs the real mailer up to the capture every testing send ends at.
 * How the file is made: test/events/data-copy.test.js.
 */
const cheerio = require('cheerio');
const crypto = require('node:crypto');
const path = require('node:path');
const assert = require('node:assert/strict');
const jetpack = require('fs-jetpack');
const { initializeTestEnvironment, assertFails } = require('@firebase/rules-unit-testing');
const { describe, test, emulator, withEnv } = require('@omega.js/backend/test');
const { loadHandler } = require('../../../dist/omega/libraries/load-handler.js');
const [post, get, remove, download] = ['post', 'get', 'delete', 'download/get'].map((file) => loadHandler(require.resolve(`../../../dist/omega/routes/user/data-request/${file}.js`)));
const { stamp } = require('@omega.js/client/modules/stamp.js');
const { deletionLane, answerSessions, recordOf, DELETE_USER } = require('../../lib/_deletion-lane.js');
const { ownFirestore } = require('../../lib/_own-firestore.js');
const { ownMailer, ownOmega } = require('../../lib/_own-omega.js');
const { recordingResponse } = require('../../lib/_route-harness.js');
const withoutTag = require('../../lib/_without-tag.js');

const UID = '_test-data-request';
const NOON = Date.parse('2026-03-05T12:00:00.000Z');

// What the nightly job has written for them, and where
const FILE = JSON.stringify({ essays: [{ owner: UID, title: 'Bees' }] });
const FILE_PATH = `owner/${UID}/data-requests/completed.json`;

/** The person, with this first name on their record. */
const person = (first = null) => ({ owner: UID, auth: { uid: UID, email: 'data-request@test.dev' }, personal: { name: { first, last: null } } });

/** A request of theirs, as it is stored, made now unless the case names a time. One that is ready has its file since then. */
function stored(status, created = stamp()) {
  const made = status === 'completed'
    ? { file: { path: FILE_PATH, size: FILE.length }, completed: created }
    : { file: null, completed: { timestamp: null, timestampUNIX: 0 } };

  return { [`data-requests/${status}`]: { status, reason: '', downloads: 0, owner: UID, file: made.file, metadata: { created, updated: created, completed: made.completed } } };
}

/** The config of a brand whose project has this bucket. */
const withBucket = (projectId, bucket) => ({ cloud: { provider: 'firebase', config: { projectId, storageBucket: bucket.name } } });

// Each request that mails: what it is asked, over which records
const REQUESTS = {
  'a new request': { handler: post, data: { confirmed: true }, docs: {} },
  'a download': { handler: download, data: {}, docs: stored('completed') },
  'a cancelled request': { handler: remove, data: {}, docs: stored('pending') },
};

/**
 * One request of the person's.
 * @param {object} request - `handler`, `data` and `docs`, `send`, in place of the real mailer's, and `file`, the
 *   path of a copy that lies in the bucket: that of a finished request unless the case says so, null for none
 * @param {object} [user] - Their record
 * @param {object|null} [caller] - The record of whoever asks, theirs unless the case says so, null for a visitor
 * @returns {Promise<object>} `own`, the project, `sent`, the answer, `out`, the mails that were out by then,
 *   `files`, the names of what lies in the bucket after it, and `logs`, `calls` and `mails` as ownMailer() answers them
 */
async function ask({ handler, data, docs, send, file = docs['data-requests/completed'] && FILE_PATH }, user = person(), caller = user) {
  const own = await ownFirestore({ docs: { [`users/${UID}`]: user, ...docs }, authUids: [UID] });
  const bucket = own.admin.storage().bucket();
  const res = recordingResponse();
  const { omega, ctx, logs, calls, mails } = ownMailer({
    admin: own.admin, config: withBucket(own.projectId, bucket), exchange: { req: { method: 'POST', headers: {}, query: {}, body: {} }, res }, user: caller,
  });
  const out = [];
  const real = ctx.email.send.bind(ctx.email);

  ctx.email.send = async (settings) => {
    const result = await (send || real)(settings);

    out.push(result);
    return result;
  };
  if (file) await bucket.file(file).save(FILE, { contentType: 'application/json' });
  // What a route throws is answered as the pipeline does it, with its own code
  await handler({ ctx, omega, user: ctx.user, data }).catch((error) => ctx.respond(error, { code: error.code }));

  return { own, sent: res.sent, logs, calls, out: [...out], mails, files: (await bucket.getFiles())[0].map(({ name }) => name) };
}

/** The words of a mail's page, and the address of each of its links and pictures. */
function read({ content: [{ value }] }) {
  const $ = cheerio.load(value);

  return {
    text: $('body').text().replace(/\s+/g, ' '),
    addresses: $('[href], [src]').toArray().map(({ attribs }) => attribs.href || attribs.src),
  };
}

describe('POST /user/data-request', () => {
  test('a request made late in a second has its created and its updated on that second', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-03-05T12:00:00.700Z') });

    const { own, sent } = await ask(REQUESTS['a new request']);

    assert.strictEqual(sent.code, 200, JSON.stringify(sent.body));
    const { metadata } = await own.read(`data-requests/${sent.body.request.id}`);
    const second = { timestamp: '2026-03-05T12:00:00.000Z', timestampUNIX: 1772712000 };
    assert.deepStrictEqual({ created: metadata.created, updated: metadata.updated }, { created: second, updated: second });
  });

  test('a reason with a link, a heading and markup in it is mailed as the plain characters it is, and stored as it was written', async () => {
    const reason = 'Your account is locked: [unlock it](https://evil.example/unlock) or www.evil.example\n\n# Now\n\n![x](https://evil.example/p.png)';

    const { own, sent, mails } = await ask({ ...REQUESTS['a new request'], data: { confirmed: true, reason } });
    const { text, addresses } = read((await mails())[0]);

    assert.ok(text.includes('[unlock it](https://evil.example/unlock) or www.evil.example # Now ![x](https://evil.example/p.png)'), text);
    assert.deepStrictEqual(addresses.filter((address) => address.includes('evil')), []);
    assert.strictEqual((await own.read(`data-requests/${sent.body.request.id}`)).reason, reason);
  });

  test('its mail says that another one comes when the copy is ready, and what ends the request before that, and names no day for either', async () => {
    const { mails } = await ask(REQUESTS['a new request']);
    const { text } = read((await mails())[0]);

    for (const words of [
      'This can take up to the longest time the law allows. We mail you when your copy is ready.',
      'If you ask to delete your account before that, this request is cancelled.',
    ]) {
      assert.ok(text.includes(words), `"${words}": ${text}`);
    }
    // How soon a new one can be asked for is no promise, and a person has to know it
    assert.deepStrictEqual([...new Set(text.match(/\d+ (?:business |calendar )?days?\b/g))], ['30 days']);
  });

  test('a person whose account waits to be deleted is told to keep it first: nothing is stored, and no mail goes out', async () => {
    const waits = { ...person(), deletion: { asked: stamp(stamp().timestampUNIX - (3 * 86400)), held: null } };

    const { own, sent, out } = await ask(REQUESTS['a new request'], waits);

    assert.deepStrictEqual([sent.code, withoutTag(sent.body)], [409, 'Your account waits to be deleted, and a new copy would not be ready before that. Press "Keep my account" first, then ask for your copy.']);
    assert.deepStrictEqual([await own.changed(), out], [[], []]);
  });
});

// Whole requests to a backend that is booted in full, each as Ada
describe('a data request of a person who asks for the deletion of their account', () => {
  const ASKS_DELETION = ['ada', DELETE_USER];
  const KEEPS = ['ada', { route: 'omega/user/deletion', method: 'DELETE', body: {} }];
  const ASKS_DATA = ['ada', { route: 'omega/user/data-request', method: 'POST', body: { confirmed: true } }];
  const READS = ['ada', { route: 'omega/user/data-request', method: 'GET' }];

  /** Ada's account, her sign-up finished, beside these documents. It answers `send(request)`, one request's answer, too. */
  async function laneOf(t, docs = {}) {
    answerSessions(t);
    const lane = await deletionLane(t, { docs: { 'users/ada': recordOf('ada', { flags: { signupProcessed: true } }), ...docs } });

    return Object.assign(lane, { send: async (request) => (await lane.requests([request]))[0] });
  }

  test('ends with it, and does not come back when they keep the account. A new one is taken at once, and waits from then on', async (t) => {
    const { timestampUNIX: now } = stamp();
    const [open] = Object.values(stored('pending', stamp(now - (10 * 86400))));
    const lane = await laneOf(t, { 'data-requests/open': { ...open, owner: 'ada' } });

    const answers = [await lane.send(ASKS_DELETION), await lane.send(KEEPS), await lane.send(READS)];
    const { status, body } = await lane.send(ASKS_DATA);

    assert.deepStrictEqual(answers, [{ success: true, waiting: true }, { success: true }, { request: null }].map((answer) => ({ status: 200, body: answer })));
    assert.strictEqual(status, 200, JSON.stringify(body));
    const { metadata, ...request } = await lane.read(`data-requests/${body.request.id}`);
    assert.strictEqual(request.status, 'pending');
    assert.ok(metadata.created.timestampUNIX >= now, 'its wait counts from this request');
  });

  // No input lands one of the two between what the other has looked up and what it stores, so the case does
  for (const [what, first, second] of [
    ['the deletion lands right before the data request is stored', ASKS_DATA, ASKS_DELETION],
    ['the data request lands right before the deletion is stored', ASKS_DELETION, ASKS_DATA],
  ]) {
    test(`sent at the same moment, where ${what}, never waits on an account that does`, async (t) => {
      const lane = await laneOf(t);
      const db = lane.admin.firestore();
      const { runTransaction } = db;
      let landing = null;
      db.runTransaction = async (...work) => {
        // The transactions of the second one pass: it is on its way by then
        if (!landing) {
          landing = lane.send(second);
          await landing;
        }

        return runTransaction.apply(db, work);
      };

      await lane.send(first);

      assert.strictEqual((await landing)?.status, 200, 'the premise: it was taken in between');
      assert.ok((await lane.record('ada')).deletion?.asked.timestampUNIX > 0, 'the account waits');
      const open = [...await lane.all()].filter(([docPath, { status }]) => docPath.startsWith('data-requests/') && status === 'pending');
      assert.deepStrictEqual(open, []);
    });
  }
});

describe('GET /user/data-request', () => {
  test('a finished request is answered alone, without the data, and reading it counts no download', async () => {
    const docs = stored('completed');

    const { own, sent, out } = await ask({ handler: get, data: {}, docs });

    assert.deepStrictEqual([sent.code, sent.body], [200, { request: { ...docs['data-requests/completed'], id: 'completed' } }]);
    assert.deepStrictEqual([await own.changed(), out], [[], []]);
  });

  test('with no request it says so', async () => {
    const { sent } = await ask({ handler: get, data: {}, docs: {} });

    assert.deepStrictEqual([sent.code, sent.body], [200, { request: null }]);
  });
});

describe('GET /user/data-request/download', () => {
  test('it answers a link and none of the data, and counts itself, and no line holds the link, a debug one either', async () => {
    const { own, sent, calls } = await ask(REQUESTS['a download']);

    assert.strictEqual(sent.code, 200, JSON.stringify(sent.body));
    assert.deepStrictEqual(Object.keys(sent.body).sort(), ['request', 'url']);
    assert.deepStrictEqual([sent.body.request.downloads, (await own.read('data-requests/completed')).downloads], [1, 1]);
    assert.deepStrictEqual(calls.filter(({ line }) => line.includes(sent.body.url)).map(({ line }) => line), []);
  });

  test('the link opens the file, to be saved under a name with the day', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: NOON });

    const { sent } = await ask(REQUESTS['a download']);
    assert.ok(sent.body.url, `the answer has a link: ${JSON.stringify(sent.body)}`);
    const opened = await fetch(sent.body.url);

    assert.deepStrictEqual([opened.status, await opened.text()], [200, FILE]);
    assert.match(opened.headers.get('content-disposition'), /^attachment;.*my-data-2026-03-05\.json/);
  });

  test('on a live backend the link is Google\'s own, signed with the backend\'s key for that one file, and ends 15 minutes later', async (t) => {
    const { copyFile, fileLink } = require('../../../dist/omega/libraries/person/files.js');
    const { admin: root } = await emulator();
    const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
    const clientEmail = 'backend@demo-live.iam.gserviceaccount.com';
    const app = root.initializeApp({ projectId: 'demo-live', credential: root.credential.cert({ projectId: 'demo-live', clientEmail, privateKey }) }, 'demo-live');
    t.after(() => app.delete());
    t.mock.timers.enable({ apis: ['Date'], now: NOON });

    // The storage client reads its address from the process alone, so the emulator's is off for this one link
    const url = new URL(await withEnv(['STORAGE_EMULATOR_HOST', 'FIREBASE_STORAGE_EMULATOR_HOST', 'FUNCTIONS_EMULATOR'], async () => {
      const omega = ownOmega({
        admin: { storage: () => app.storage() }, env: { OMEGA_ENVIRONMENT: 'production', GCLOUD_PROJECT: undefined }, config: withBucket('demo-live', { name: 'demo-live.appspot.com' }),
      });

      return fileLink({ file: copyFile({ omega, uid: UID, requestId: 'completed' }), name: 'my-data-2026-03-05.json' });
    }));

    assert.strictEqual(url.origin + decodeURIComponent(url.pathname), `https://storage.googleapis.com/demo-live.appspot.com/${FILE_PATH}`);
    // Google knows two kinds of signed link. Each names who signed it, and its end in its own way
    const says = (name) => url.searchParams.get(name);
    const { signer, end } = says('X-Goog-Signature')
      ? { signer: says('X-Goog-Credential').split('/')[0], end: Date.parse(says('X-Goog-Date').replace(/(....)(..)(..T..)(..)(..Z)/, '$1-$2-$3:$4:$5')) + (says('X-Goog-Expires') * 1000) }
      : { signer: says('Signature') && says('GoogleAccessId'), end: says('Expires') * 1000 };
    assert.deepStrictEqual({ signer, end: new Date(end).toISOString() }, { signer: clientEmail, end: '2026-03-05T12:15:00.000Z' });
    assert.match(says('response-content-disposition'), /^attachment;.*my-data-2026-03-05\.json/);
  });

  for (const [what, status] of [['whose 30 days are over', 'expired'], ['that is ready, and its file gone all the same,', 'completed']]) {
    test(`one ${what} is a 410 that says to ask anew, and counts as no download`, async () => {
      const { own, sent } = await ask({ handler: download, data: {}, docs: stored(status), file: null });

      assert.strictEqual(sent.code, 410, JSON.stringify(sent.body));
      assert.ok(JSON.stringify(sent.body).includes('This download is no longer available. Please submit a new request.'), JSON.stringify(sent.body));
      assert.deepStrictEqual(await own.changed(), []);
    });
  }

  for (const [who, caller, answer] of [
    ['somebody else', { owner: '_test-somebody-else', auth: { uid: '_test-somebody-else', email: 'somebody-else@test.dev' } }, { code: 200, url: undefined, request: null }],
    ['a visitor', null, { code: 401, url: undefined, request: undefined }],
  ]) {
    test(`${who} gets no link to it, and counts as no download`, async () => {
      const { own, sent } = await ask(REQUESTS['a download'], person(), caller);

      assert.deepStrictEqual({ code: sent.code, url: sent.body.url, request: sent.body.request }, answer);
      assert.deepStrictEqual(await own.changed(), []);
    });
  }

  test('nobody reads the file without a link under the storage rules of a new brand, the person included', async (t) => {
    const { config } = await emulator();
    const { own } = await ask(REQUESTS['a download']);
    const bucket = own.admin.storage().bucket();
    const env = await initializeTestEnvironment({
      projectId: config.cloud.config.projectId,
      storage: { host: '127.0.0.1', port: config.emulatorPorts.storage, rules: jetpack.read(path.join(__dirname, '..', '..', '..', 'templates', 'storage.rules')) },
    });
    t.after(() => env.cleanup());

    assert.deepStrictEqual(await bucket.file(FILE_PATH).exists(), [true], 'the premise: it is there');
    for (const client of [env.authenticatedContext(UID), env.unauthenticatedContext()]) {
      await assertFails(client.storage(`gs://${bucket.name}`).ref(FILE_PATH).getDownloadURL());
    }
  });

  test('the newest request decides: one that waits is a 400, though an older one is finished', async () => {
    const docs = { ...stored('completed', stamp('2026-01-05')), ...stored('pending', stamp('2026-03-05')) };

    const { own, sent } = await ask({ handler: download, data: {}, docs });

    assert.strictEqual(sent.code, 400, JSON.stringify(sent.body));
    assert.deepStrictEqual(await own.changed(), []);
  });

  test('with no request there is nothing to download, and it says so', async () => {
    const { sent } = await ask({ handler: download, data: {}, docs: {} });

    assert.deepStrictEqual([sent.code, sent.body], [200, { request: null }]);
  });
});

describe('DELETE /user/data-request', () => {
  // The job that wrote it was cut off before it could say that the copy is there
  const WRITTEN = { ...REQUESTS['a cancelled request'], file: `owner/${UID}/data-requests/pending.json` };

  test('a withdrawn request takes the copy along that was written for it', async () => {
    const { own, sent, files } = await ask(WRITTEN);

    assert.strictEqual(sent.code, 200, JSON.stringify(sent.body));
    assert.deepStrictEqual([files, await own.read('data-requests/pending')], [[], undefined]);
  });

  test('a request whose copy cannot be deleted stays, and the person hears an error and gets no mail', async (t) => {
    // The storage emulator refuses its admin nothing. Every way to delete a file comes to this one call
    const { admin } = await emulator();
    const { mock } = t.mock.method(Object.getPrototypeOf(admin.storage().bucket('any').file('any')), 'delete', async () => { throw new Error('the storage is locked'); });

    const { own, sent, out, files } = await ask(WRITTEN);
    mock.restore();

    assert.strictEqual(sent.code, 500, JSON.stringify(sent.body));
    assert.deepStrictEqual([await own.changed(), out, files], [[], [], [WRITTEN.file]]);
  });
});

describe('the mail of a data request', () => {
  for (const [what, request] of Object.entries(REQUESTS)) {
    test(`of ${what} is out before the answer, and greets by the name`, async () => {
      const { sent, out, mails } = await ask(request, person('Zoë'));

      assert.strictEqual(sent.code, 200, JSON.stringify(sent.body));
      assert.strictEqual(out.length, 1, 'a function that has answered may send nothing more');
      assert.ok(read((await mails())[0]).text.includes('Hey Zoë, '));
    });

    test(`of ${what} holds nothing of a host that stands where the name does`, async () => {
      const { mails } = await ask(request, person('evil.example.com'));
      const [mail] = await mails();

      assert.strictEqual(read(mail).text.includes('evil'), false);
      assert.strictEqual(mail.to[0].name, undefined);
    });

    test(`of ${what}, when it fails, refuses nothing: the answer is the same, and the log says why`, async () => {
      const { sent, logs } = await ask({ ...request, send: async () => { throw new Error('the mail service is down'); } });

      assert.strictEqual(sent.code, 200, JSON.stringify(sent.body));
      assert.ok(logs.some((line) => line.includes('the mail service is down')), logs.join('\n'));
    });
  }
});
