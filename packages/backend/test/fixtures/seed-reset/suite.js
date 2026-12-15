/**
 * The seed reset suite's target suite: it records beside the target what the
 * run's own seed left, then seeds twice more, once while on-create answers
 * nothing and once while the Auth emulator refuses the bulk clear. Between
 * them it resets one account twice, its triggers late.
 */
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const assert = require('node:assert/strict');
const { test, emulator, withEnv, SPAWN_TIMEOUT } = require('@omega.js/backend/test');

const ROOT = path.join(__dirname, '..', '..');
const BACKEND = path.join(ROOT, 'node_modules', '@omega.js', 'backend');
const { seedAccounts } = require(path.join(BACKEND, 'dist', 'cli', 'utils', 'test-run.js'));
const { getAccountDefinitions, recreateAccount } = require(path.join(BACKEND, 'dist', 'test', 'test-accounts.js'));
const { fastPolls } = require(path.join(BACKEND, 'test', 'lib', '_fast-polls.js'));

const at = (name) => path.join(ROOT, name);
const record = (name, facts) => fs.writeFileSync(at(name), JSON.stringify(facts));

/** Each auth account's creation time by uid, and the uids whose record holds its api key. */
async function store(admin) {
  const { users } = await admin.auth().listUsers();
  const { docs } = await admin.firestore().collection('users').get();
  return {
    auth: Object.fromEntries(users.map(({ uid, metadata }) => [uid, metadata.creationTime])),
    records: docs.filter((doc) => doc.data().api?.privateKey).map(({ id }) => id),
  };
}

/** The verb's own seed of this target: the line its failure prints, and the store on both sides of it. */
async function seedAgain({ admin, config }) {
  const before = await store(admin);
  const error = await seedAccounts(admin, config, []).then(() => null, ({ message }) => message);
  return { error, before, after: await store(admin) };
}

test('records what the seed left', { timeout: SPAWN_TIMEOUT * 2 }, async (t) => {
  const { admin } = await emulator();
  const deleted = fs.readFileSync(at('deleted.txt'), 'utf8').split('\n').filter(Boolean);

  // A delete the seed asked for takes the record once on-delete runs, so each is waited out first.
  for (const uid of deleted) {
    await t.waitFor(async () => assert.ok(!(await admin.firestore().doc(`users/${uid}`).get()).exists, `${uid} is gone`), { timeout: SPAWN_TIMEOUT });
  }

  record('first.json', { deleted, ...await store(admin) });
});

test('records a seed whose on-create never answers', async (t) => {
  const run = await emulator();
  fs.writeFileSync(at('silent.txt'), '');
  t.after(() => fs.rmSync(at('silent.txt')));

  fastPolls(t);

  record('silent.json', await seedAgain(run));
});

test('records a reset of an account whose delete is still to run', async (t) => {
  const { admin, config } = await emulator();
  const account = getAccountDefinitions(config.domain, config).basic;
  fs.writeFileSync(at('hold-delete.txt'), '');
  t.after(() => fs.rmSync(at('hold-delete.txt'), { force: true }));

  await admin.auth().deleteUser(account.uid);
  const reset = recreateAccount(admin, account).then(() => null, ({ message }) => message);
  fs.rmSync(at('hold-delete.txt'));

  record('reset-again.json', { error: await reset, ...await store(admin) });
});

test('records a reset whose two triggers are both late', { timeout: SPAWN_TIMEOUT * 3 }, async (t) => {
  const { http } = await emulator();
  for (const name of ['silent.txt', 'hold-delete.txt']) {
    fs.writeFileSync(at(name), '');
    t.after(() => fs.rmSync(at(name), { force: true }));
  }

  // on-delete takes a good part of the reset's one limit, and on-create never answers.
  const release = setTimeout(() => fs.rmSync(at('hold-delete.txt')), 20000);
  t.after(() => clearTimeout(release));

  record('reset-late.json', await http.as('premium-active').post('omega/test/reset-account', {}, { timeout: SPAWN_TIMEOUT * 2 }));
});

test('records a seed whose bulk clear is refused', async (t) => {
  const run = await emulator();
  const [host, port] = process.env.FIREBASE_AUTH_EMULATOR_HOST.split(':');

  // The Auth emulator, but for its bulk clear.
  const door = http.createServer((request, response) => {
    if (request.method === 'DELETE') {
      response.writeHead(503).end('the door is shut');
      return;
    }
    const { method, url, headers } = request;
    request.pipe(http.request({ host, port, method, path: url, headers }, (answer) => {
      response.writeHead(answer.statusCode, answer.headers);
      answer.pipe(response);
    }));
  });
  await new Promise((resolve) => { door.listen(0, '127.0.0.1', resolve); });
  t.after(() => { door.closeAllConnections(); door.close(); });

  // The process is changed and put back: firebase-admin reads the Auth host off it alone.
  record('refused.json', await withEnv({ FIREBASE_AUTH_EMULATOR_HOST: `127.0.0.1:${door.address().port}` }, () => seedAgain(run)));
});
