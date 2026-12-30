/**
 * Test: `firestore:delete` and `auth:delete` under `--production`, each a real
 * `omega` run with no terminal. `--yes` approves the question, `--force` does not.
 * The one answered with a no runs in this process, at streams that read as a terminal.
 * The target's service account is made up, and the emulator hosts in the child's
 * env keep its "production" on the run's emulator, in a project of the case's own.
 * The deployed backend, which deletes the account, is a server on this machine.
 */
const crypto = require('node:crypto');
const http = require('node:http');
const { PassThrough } = require('node:stream');
const assert = require('node:assert/strict');
const { describe, test, emulator, start, captureWrites, mkTmp, ownEnv, SPAWN_TIMEOUT } = require('@omega.js/backend/test');
const AuthCommand = require('../../dist/cli/commands/auth.js');
const { setPromptStreams } = require('../../dist/vendor/devkit/prompt.js');
const { backendTarget, childEnv } = require('../lib/_backend-target.js');
const { ownFirestore } = require('../lib/_own-firestore.js');

const CLI_RUN = require.resolve('../../dist/cli/run.js');
const DOC = 'notes/kept';

/** A stand-in for the deployed backend, which is a cloud: `asked` keeps what each request says, and each is answered as done. */
async function deployedBackend(t) {
  const asked = [];
  const server = http.createServer(async (req, res) => {
    const { uid } = JSON.parse(Buffer.concat(await req.toArray()).toString());

    asked.push({ method: req.method, path: new URL(req.url, 'http://127.0.0.1').pathname, key: req.headers['omega-admin-key'], uid });
    res.writeHead(200, { 'content-type': 'application/json' }).end('{"success":true}');
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  t.after(() => server.close());

  return { asked, url: `http://127.0.0.1:${server.address().port}` };
}

/**
 * A document, a user, a target in `dir` signed in to their project, which holds these `files` too, and its deployed
 * backend; `omega` runs one command line in it.
 */
async function production(t, files = {}) {
  const uid = `production-delete-${crypto.randomUUID()}`;
  const own = await ownFirestore({ docs: { [DOC]: { a: 1 } }, authUids: [uid] });
  const { projectId } = own.admin.auth().app.options;
  const { privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  const dir = backendTarget({
    'service-account.json': JSON.stringify({ project_id: projectId, private_key: privateKey, client_email: `cli@${projectId}.iam.gserviceaccount.com` }),
    ...files,
  });
  const { FIRESTORE_EMULATOR_HOST, FIREBASE_AUTH_EMULATOR_HOST } = process.env;
  const env = childEnv({ FIRESTORE_EMULATOR_HOST, FIREBASE_AUTH_EMULATOR_HOST, NO_COLOR: '1' });
  // The target's own .env names its key
  delete env.OMEGA_ADMIN_KEY;

  return {
    uid,
    dir,
    backend: await deployedBackend(t),
    async omega(...args) {
      const started = start(process.execPath, [CLI_RUN, ...args], { cwd: dir, env });
      const { status } = await started.done;

      return { status, output: started.output() };
    },
    docExists: async () => await own.read(DOC) !== undefined,
    userExists: async () => (await own.admin.auth().listUsers()).users.some((user) => user.uid === uid),
  };
}

describe('a delete in production', () => {
  test('--yes approves both deletes, typed before the verb or after it, and the account is the backend\'s to delete', async (t) => {
    const live = await production(t);
    const { asked, url } = live.backend;

    const doc = await live.omega('--yes', 'firestore:delete', DOC, '--production');
    assert.strictEqual(doc.status, 0, doc.output);
    assert.strictEqual(await live.docExists(), false, doc.output);

    const user = await live.omega('auth:delete', live.uid, '--production', '--yes', '--url', url);
    assert.strictEqual(user.status, 0, user.output);
    assert.deepStrictEqual(asked, [{ method: 'DELETE', path: '/omega/user', key: 'runner-admin-key', uid: live.uid }], user.output);
    assert.strictEqual(await live.userExists(), true, 'the command itself deletes nobody');
  });

  test('--force answers no question: with no terminal both are refused naming --yes, and nothing is deleted', async (t) => {
    const live = await production(t);
    const { asked, url } = live.backend;

    for (const [verb, ...what] of [['firestore:delete', DOC], ['auth:delete', live.uid, '--url', url]]) {
      const { status, output } = await live.omega(verb, ...what, '--production', '--force');
      assert.notStrictEqual(status, 0, `${verb}: ${output}`);
      assert.match(output, /No terminal to answer "Delete .* from PRODUCTION\?": pass --yes to approve it\./, verb);
    }
    assert.deepStrictEqual([await live.docExists(), await live.userExists(), asked], [true, true, []]);
  });

  // In this process, since a question needs a terminal: the prompt reads the case's own streams
  test('a no to auth:delete deletes nobody, and is no error', async (t) => {
    const { admin } = await emulator();
    const { dir, backend: { asked, url } } = await production(t);
    const uid = `production-no-${crypto.randomBytes(4).toString('hex')}`;
    await admin.auth().createUser({ uid });
    t.after(() => admin.auth().deleteUser(uid));
    const [input, output] = [new PassThrough(), new PassThrough()].map((stream) => Object.assign(stream, { isTTY: true }));
    let drawn = '';
    output.on('data', (chunk) => { drawn += chunk; });
    setPromptStreams({ input, output });
    t.after(() => setPromptStreams(null));
    const writes = captureWrites(t);

    const command = new AuthCommand({
      options: {},
      firebaseProjectPath: dir,
      argv: { _: ['auth:delete', uid], production: true, url },
      env: ownEnv({ OMEGA_HOME: mkTmp('omega-production-no-home-'), OMEGA_ADMIN_KEY: undefined, OMEGA_YES: undefined }),
    }).execute();
    await t.waitFor(() => assert.ok(drawn.includes('PRODUCTION?'), drawn), { timeout: SPAWN_TIMEOUT });
    input.write('n\r');
    const code = await command;
    writes.stop();

    // The CLI ends with the number a command answers, else with 0
    assert.strictEqual(code ?? 0, 0);
    assert.deepStrictEqual([(await admin.auth().getUser(uid)).uid, asked], [uid, []]);
  });

  test('auth:delete with no admin key in the .env says so in one line ahead of its look for the user and its question, prints no value, and ends with 1', async (t) => {
    const live = await production(t, { '.env': 'OMEGA_WEBHOOK_KEY="webhook-key-of-the-case"\nUNSUBSCRIBE_HMAC_KEY="hmac-key-of-the-case"\n' });
    const { asked, url } = live.backend;

    for (const who of [live.uid, 'nobody']) {
      const { status, output } = await live.omega('auth:delete', who, '--production', '--url', url);
      const lines = output.split('\n').filter((line) => line.includes('OMEGA_ADMIN_KEY'));

      assert.strictEqual(status, 1, output);
      assert.strictEqual(lines.length, 1, output);
      assert.ok(lines[0].includes('.env'), output);
      assert.deepStrictEqual(['User not found', 'from PRODUCTION?', 'key-of-the-case'].filter((words) => output.includes(words)), [], output);
    }
    assert.deepStrictEqual([await live.userExists(), asked], [true, []]);
  });
});
