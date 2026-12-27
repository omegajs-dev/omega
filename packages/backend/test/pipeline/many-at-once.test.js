/**
 * Test: one instance serving many requests at the same moment, as one copy of a deployed
 * function does. The functions emulator starts a process for each request, so it cannot
 * show this: the suite serves the function from its own process, and hands it no request
 * before the last one is here (`serveTogether`), over a Firestore of the case's own.
 */
const fs = require('node:fs');
const assert = require('node:assert/strict');
const { describe, test, mkTmp, writeTree, SPAWN_TIMEOUT } = require('@omega.js/backend/test');
const { bootFull } = require('../lib/_boot-omega.js');
const { serveOnce, serveTogether } = require('../lib/_handler-cases.js');
const { ownFirestore } = require('../lib/_own-firestore.js');
const { ownOmega } = require('../lib/_own-omega.js');

const REQUESTS = 30;
const LIMIT = 100000;

// Three people whose counters start a thousand apart, so a count says whose it is
const PEOPLE = ['ada', 'ben', 'cho'].map((name, at) => ({ uid: `many-at-once-${name}`, key: `key-of-${name}`, start: (at + 1) * 1000 }));

/** Each person's account document, by path. */
const ACCOUNTS = Object.fromEntries(PEOPLE.map(({ uid, key, start }) => [`users/${uid}`, {
  auth: { uid, email: `${uid}@omegajs-test.dev` },
  api: { clientId: `client-${uid}`, privateKey: key },
  subscription: { product: { id: 'basic' }, status: 'active' },
  usage: { requests: { monthly: start, daily: start, total: start } },
}]));

/** One instance booted in full over those accounts, and `read`, one document as it stands. */
async function ownInstance(t) {
  const { admin, read } = await ownFirestore({ docs: ACCOUNTS });
  const omega = bootFull(t);
  omega.firebase.admin = admin;
  Object.assign(omega.config, {
    features: { requests: { name: 'Requests', usage: { pace: false } } },
    payment: { products: [{ id: 'basic', name: 'Basic', features: { requests: LIMIT } }] },
  });

  return { omega, read };
}

/** Its `omega_api`. */
const ownApi = async (t) => (await ownInstance(t)).omega.functions.omega_api;

/** Whose request is the nth, and what it asks: every other one counts a use, the rest read the account. */
const personOf = (n) => PEOPLE[n % PEOPLE.length];
const counts = (n) => n % 2 === 0;

/** The nth request. */
function requestOf(n) {
  const headers = { authorization: `Bearer ${personOf(n).key}` };

  return counts(n)
    ? { path: '/omega/test/usage', method: 'POST', body: { amount: 1 }, headers }
    : { path: '/omega/test/authenticate', headers };
}

/** The nth answer is its own person's, and so are the counters in it. */
function assertOwn({ status, text }, n) {
  const { uid, start } = personOf(n);
  assert.strictEqual(status, 200, `request ${n}: ${text}`);

  const answer = JSON.parse(text);
  const used = counts(n) ? answer.before.used : answer.user.usage.requests.monthly;
  assert.ok(used >= start && used < start + REQUESTS, `request ${n} of ${uid} answers a count of ${used}`);

  if (counts(n)) assert.strictEqual(answer.after.used, used + 1, `request ${n} counts its own use`);
  else assert.strictEqual(answer.user.auth.uid, uid, `request ${n} answers its own person`);
}

describe('one instance, many requests at once', () => {
  test('thirty-at-once-each-answer-its-own-person-and-counters', async (t) => {
    const api = await ownApi(t);

    const answers = await serveTogether(api, Array.from({ length: REQUESTS }, (_, n) => requestOf(n)));

    answers.forEach(assertOwn);
  });

  test('one-that-fails-gets-the-error-and-the-other-29-their-answers', async (t) => {
    const api = await ownApi(t);
    const failing = 14;
    const requests = Array.from({ length: REQUESTS }, (_, n) => requestOf(n));
    requests[failing].body.amount = LIMIT + 1;

    const answers = await serveTogether(api, requests);

    assert.strictEqual(answers[failing].status, 429, answers[failing].text);
    assert.match(answers[failing].text, /You have used all 100000 of your Requests/);
    answers.forEach((answer, n) => { if (n !== failing) assertOwn(answer, n); });
  });
});

describe('uses counted at once, on one instance', () => {
  // None counts before every request of its group has read its counters
  const COUNT = `export default async ({ ctx, omega, usage }) => {
  await usage.read('requests');
  await omega.allHaveRead();
  return ctx.respond(await usage.consume('requests'));
};
`;

  /** One request of each of `people`, all at once: what each answered, and the count its header shows. */
  async function countAtOnce(omega, people) {
    const routesDir = writeTree({ 'count/post.js': COUNT }, 'omega-many-count-');
    const everyone = Promise.withResolvers();
    const responses = [];
    let read = 0;
    omega.allHaveRead = () => {
      read += 1;
      if (read === people.length) everyone.resolve();
      return everyone.promise;
    };

    const answers = await serveTogether((req, res) => {
      responses.push(res);
      return omega.routes.run('count', { req, res }, { routesDir, validate: false });
    }, people.map(({ key }) => ({ path: '/count', method: 'POST', body: {}, headers: { authorization: `Bearer ${key}` } })));

    answers.forEach(({ status, text }) => assert.strictEqual(status, 200, text));

    return {
      used: answers.map(({ text }) => JSON.parse(text).used),
      shown: responses.map((res) => JSON.parse(res.getHeader('omega-properties')).usage.current.requests.monthly),
    };
  }

  test('thirty-requests-of-three-people-are-ten-uses-of-each', async (t) => {
    const { omega, read } = await ownInstance(t);

    await countAtOnce(omega, Array.from({ length: REQUESTS }, (_, n) => personOf(n)));

    for (const { uid, start } of PEOPLE) {
      const { monthly, daily, total } = (await read(`users/${uid}`)).usage.requests;
      assert.deepStrictEqual([monthly, daily, total], [start + 10, start + 10, start + 10], uid);
    }
  });

  test('two-at-once-each-answer-their-own-use-and-the-next-one-answers-all-three', async (t) => {
    const { omega } = await ownInstance(t);
    const [ada] = PEOPLE;

    const together = await countAtOnce(omega, [ada, ada]);
    const next = await countAtOnce(omega, [ada]);

    assert.deepStrictEqual(together, { used: [1001, 1001], shown: [1001, 1001] });
    assert.deepStrictEqual(next, { used: [1003], shown: [1003] });
  });
});

describe('a request that breaks before its route runs, beside slow ones', () => {
  const UPLOADS = 10;
  const BROKEN = 4;
  // A good one is slow: it answers only once the broken one is over, from its own file still there
  const PHOTOS = `import fs from 'node:fs';
import path from 'node:path';
export default async ({ ctx, omega }) => {
  await omega.brokenIsOver;
  return ctx.respond({ size: fs.statSync(ctx.request.multipart.files.photo).size, uploads: path.dirname(ctx.tmpdir) });
};
`;

  /** The nth upload: a photo whose size says whose it is. */
  const sizeOf = (n) => 1000 + n;
  function uploadOf(n) {
    const body = new FormData();
    body.set('photo', new Blob([Buffer.alloc(sizeOf(n), n)]), 'photo.bin');

    return { path: '/photos', method: 'POST', body };
  }

  /** An upload with the whole photo and no boundary to close it. */
  async function cutOff({ body, ...upload }) {
    const whole = new Response(body);
    const bytes = Buffer.from(await whole.arrayBuffer());

    return { ...upload, body: bytes.subarray(0, bytes.lastIndexOf('\r\n--')), headers: { 'Content-Type': whole.headers.get('Content-Type') } };
  }

  const BREAKS = {
    'one-whose-forwarded-host-is-no-host': { status: 500, broken: (upload) => ({ ...upload, headers: { 'x-forwarded-host': 'a b' } }) },
    'an-upload-with-no-closing-boundary': { status: 400, broken: cutOff },
  };

  for (const [what, { status, broken }] of Object.entries(BREAKS)) {
    test(`${what}-gets-the-error-the-others-their-answers-and-its-folder-goes`, async (t) => {
      // A request's folder stands in one named for the package, so a whole path there is the case's own
      const uploads = mkTmp('omega-many-broken-');
      const omega = ownOmega({ env: { npm_package_name: uploads } });
      const over = Promise.withResolvers();
      omega.brokenIsOver = over.promise;
      const options = { routesDir: writeTree({ 'photos/post.js': PHOTOS }, 'omega-many-broken-routes-'), validate: false, authenticate: false };
      const requests = Array.from({ length: UPLOADS }, (_, n) => uploadOf(n));
      requests[BROKEN] = { ...await broken(requests[BROKEN]), path: '/broken' };

      // An error nobody hears ends the process of a deployed instance. Here it fails the case.
      const answers = await serveTogether((req, res) => {
        if (req.path === '/broken') res.once('close', over.resolve);
        return omega.routes.run('photos', { req, res }, options);
      }, requests, { signal: t.signal });

      assert.strictEqual(answers[BROKEN].status, status, answers[BROKEN].text);
      answers.forEach((answer, n) => {
        if (n !== BROKEN) assert.deepStrictEqual(answer, { status: 200, text: JSON.stringify({ size: sizeOf(n), uploads }) }, `request ${n}`);
      });
      await t.waitFor(() => assert.deepStrictEqual(fs.readdirSync(uploads), [], 'a folder is still there'), { timeout: SPAWN_TIMEOUT });
    });
  }
});

describe('a request leaves nothing on the instance', () => {
  // The route keeps where its upload lay, and is asked to fail by the field `refuse`
  const PHOTOS = `import fs from 'node:fs';
export default async ({ ctx, omega, data }) => {
  omega.kept = { folder: ctx.tmpdir, bytes: fs.statSync(ctx.request.multipart.files.photo).size };
  if (data.refuse) throw new Error('the route refused the photo');
  return ctx.respond({ stored: true });
};
`;

  for (const [ending, status] of [['answered', 200], ['failed', 500]]) {
    test(`the-folder-of-an-uploaded-file-is-gone-once-the-request-has-${ending}`, async (t) => {
      const omega = ownOmega();
      const routesDir = writeTree({ 'photos/post.js': PHOTOS }, 'omega-many-uploads-');
      const body = new FormData();
      body.set('photo', new Blob([Buffer.alloc(2048, 7)]), 'photo.bin');
      if (ending === 'failed') body.set('refuse', 'yes');

      const answer = await serveOnce((req, res) => omega.routes.run('photos', { req, res }, { routesDir, validate: false, authenticate: false }), { path: '/photos', method: 'POST', body });

      assert.strictEqual(answer.status, status, answer.text);
      assert.strictEqual(omega.kept.bytes, 2048, 'the route had its file');
      await t.waitFor(() => assert.strictEqual(fs.existsSync(omega.kept.folder), false, `${omega.kept.folder} is still there`), { timeout: SPAWN_TIMEOUT });
    });
  }

  test('one-options-object-serves-two-routes-each-by-its-own-schema-and-stays-as-it-was', async () => {
    const omega = ownOmega();
    const answers = 'export default async ({ ctx, data }) => ctx.respond(data);\n';
    const needs = (field) => `export default () => ({ ${field}: { type: 'string', required: true } });\n`;
    const options = {
      authenticate: false,
      routesDir: writeTree({ 'items/get.js': answers, 'notes/get.js': answers }, 'omega-many-routes-'),
      schemasDir: writeTree({ 'items/get.js': needs('name'), 'notes/get.js': needs('text') }, 'omega-many-schemas-'),
    };
    const asGiven = { ...options };
    const serve = (name, path) => serveOnce((req, res) => omega.routes.run(name, { req, res }, options), path);

    const items = await serve('items', '/items?name=Lamp');
    const notes = await serve('notes', '/notes?text=Hello');

    assert.deepStrictEqual([items, notes].map(({ status, text }) => [status, text]), [[200, '{"name":"Lamp"}'], [200, '{"text":"Hello"}']]);
    assert.deepStrictEqual(options, asGiven);
  });
});
