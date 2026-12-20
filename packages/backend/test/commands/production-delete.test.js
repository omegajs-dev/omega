/**
 * Test: `firestore:delete` and `auth:delete` under `--production`, each a real
 * `omega` run with no terminal. `--yes` approves the question, `--force` does not.
 * The target's service account is made up, and the emulator hosts in the child's
 * env keep its "production" on the run's emulator, in a project of the case's own.
 */
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { describe, test, run } = require('@omega.js/backend/test');
const { backendTarget, childEnv } = require('../lib/_backend-target.js');
const { ownFirestore } = require('../lib/_own-firestore.js');

const CLI_RUN = require.resolve('../../dist/cli/run.js');
const DOC = 'notes/kept';

/** A document, a user and a target signed in to their project; `omega` runs one command line in it. */
async function production() {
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
  });
  const { FIRESTORE_EMULATOR_HOST, FIREBASE_AUTH_EMULATOR_HOST } = process.env;
  const env = childEnv({ FIRESTORE_EMULATOR_HOST, FIREBASE_AUTH_EMULATOR_HOST, NO_COLOR: '1' });

  return {
    uid,
    omega: (...args) => run(process.execPath, [CLI_RUN, ...args], { cwd: dir, env }),
    docExists: async () => await own.read(DOC) !== undefined,
    userExists: async () => (await own.admin.auth().listUsers()).users.some((user) => user.uid === uid),
  };
}

describe('a delete in production', () => {
  test('--yes approves both deletes, typed before the verb or after it', async () => {
    const live = await production();

    const doc = live.omega('--yes', 'firestore:delete', DOC, '--production');
    assert.strictEqual(doc.status, 0, doc.output);
    assert.strictEqual(await live.docExists(), false, doc.output);

    const user = live.omega('auth:delete', live.uid, '--production', '--yes');
    assert.strictEqual(user.status, 0, user.output);
    assert.strictEqual(await live.userExists(), false, user.output);
  });

  test('--force answers no question: with no terminal both are refused naming --yes, and nothing is deleted', async () => {
    const live = await production();

    for (const [verb, what] of [['firestore:delete', DOC], ['auth:delete', live.uid]]) {
      const { status, output } = live.omega(verb, what, '--production', '--force');
      assert.notStrictEqual(status, 0, `${verb}: ${output}`);
      assert.match(output, /No terminal to answer "Delete .* from PRODUCTION\?": pass --yes to approve it\./, verb);
    }
    assert.strictEqual(await live.docExists(), true);
    assert.strictEqual(await live.userExists(), true);
  });
});
