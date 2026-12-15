/**
 * Test: which stack a backend CLI subcommand talks to. EVERY backend CLI
 * subcommand targets the EMULATOR by default, reads and writes alike;
 * `--production` is the only opt-in to touch live, and a habitual `--emulator`
 * names the default. Two layers: the resolver itself (pure), then the two
 * command classes asking it. The default runs the real command against the
 * run's emulator; `--production` runs with `initFirebase` swapped for a recorder,
 * since the real one would reach for a service account and a live project.
 *
 * Run (from packages/backend): npm test -- test/commands/stack-choice.test.js
 */
const { resolveTarget } = require('../../dist/cli/utils/target.js');
const assert = require('node:assert/strict');
const { describe, test, captureWrites, stubModule, emulator, mkTmp, ownEnv } = require('@omega.js/backend/test');

const FIREBASE_INIT_PATH = require.resolve('../../dist/cli/commands/firebase-init.js');
const FIRESTORE_PATH = require.resolve('../../dist/cli/commands/firestore.js');
const AUTH_PATH = require.resolve('../../dist/cli/commands/auth.js');

/** Run a subcommand of the command at `commandPath`, answering what it printed. */
async function execute(t, commandPath, main) {
  const Command = require(commandPath);
  const writes = captureWrites(t);

  await new Command({ options: {}, ...main }).execute();
  writes.stop();

  return writes.stdout.join('');
}

/**
 * Run a subcommand with no flag, in the run's own target, through the real
 * Firebase door. `admin` is firebase-admin on the app that door left behind.
 */
async function runByDefault(t, commandPath, args) {
  const { admin, config } = await emulator();
  // A home of its own: the door loads the target's config, which records its brand
  const env = ownEnv({ OMEGA_HOME: mkTmp('omega-stack-choice-home-') });
  const output = await execute(t, commandPath, { firebaseProjectPath: config.projectDir, argv: { _: args }, env });

  return { admin, output, projectId: config.cloud.config.projectId };
}

// The live project's admin, as much of it as the subcommands below call.
const LIVE_ADMIN = {
  firestore: () => ({ doc: () => ({ set: async () => {} }) }),
  auth: () => ({
    getUser: async (uid) => ({ uid, email: null, toJSON: () => ({ uid }) }),
    setCustomUserClaims: async () => {},
  }),
};

/** Run a subcommand with `--production`, the Firebase door swapped for a recorder of the stack it asked for. */
async function runWithProduction(t, commandPath, args) {
  const asked = [];

  const unstubInit = stubModule(FIREBASE_INIT_PATH, {
    initFirebase: (options) => {
      asked.push(options);
      return { admin: LIVE_ADMIN, projectId: 'live-fixture' };
    },
    resolveProjectId: () => 'live-fixture',
  });

  // Drop the command module so it re-requires the stubbed door.
  delete require.cache[commandPath];

  try {
    const output = await execute(t, commandPath, { firebaseProjectPath: __dirname, argv: { _: args, production: true } });

    return { emulator: asked[0]?.emulator, output };
  } finally {
    delete require.cache[commandPath];
    unstubInit();
  }
}

/** An Auth user of the case's own on the run's emulator, deleted with the case. */
async function ownUser(t, uid) {
  const { admin } = await emulator();

  await admin.auth().createUser({ uid });
  t.after(() => admin.auth().deleteUser(uid));
}

describe('CLI target selection — emulator by default, live only with --production', () => {
  test('every-subcommand-defaults-to-the-emulator', async () => {
    assert.strictEqual(resolveTarget({}).emulator, true, 'no flags should default to the emulator');
    assert.strictEqual(resolveTarget({}).label, 'emulator', 'no flags should be labelled emulator');
  });

  test('production-flag-is-the-only-way-to-the-live-stack', async () => {
    assert.strictEqual(resolveTarget({ production: true }).emulator, false, '--production should hit live');
    assert.strictEqual(resolveTarget({ production: true }).label, 'production', '--production should be labelled production');
  });

  test('emulator-flag-names-the-default-and-consults-nothing', async () => {
    assert.strictEqual(resolveTarget({ emulator: true }).emulator, true, '--emulator lands where the default already goes');
    assert.strictEqual(resolveTarget({ emulator: true, production: true }).emulator, false, '--production wins; --emulator is not consulted');
  });

  test('firestore-set-writes-the-emulator-with-no-flag', async (t) => {
    const docPath = '_test-stack-choice/target';
    const run = await runByDefault(t, FIRESTORE_PATH, ['firestore:set', docPath, '{"a":1}']);
    const ref = run.admin.firestore().doc(docPath);
    t.after(() => ref.delete());

    assert.deepStrictEqual((await ref.get()).data(), { a: 1 }, "the document is on the run's emulator");
    assert.strictEqual(run.output.includes(`Target: ${run.projectId} (emulator)`), true, `The output should name the stack it hit: ${run.output}`);
  });

  test('firestore-set-with-production-asks-for-the-live-stack', async (t) => {
    const run = await runWithProduction(t, FIRESTORE_PATH, ['firestore:set', '_test-stack-choice/target', '{"a":1}']);

    assert.strictEqual(run.emulator, false, 'firestore:set --production should have initialized against live');
    assert.strictEqual(run.output.includes('production'), true, `The output should name the stack it hit: ${run.output}`);
  });

  test('auth-set-claims-writes-the-emulator-with-no-flag', async (t) => {
    const uid = '_test-stack-choice-claims';
    await ownUser(t, uid);
    const run = await runByDefault(t, AUTH_PATH, ['auth:set-claims', uid, '{"admin":true}']);

    assert.deepStrictEqual((await run.admin.auth().getUser(uid)).customClaims, { admin: true }, "the claims are on the run's emulator");
    assert.strictEqual(run.output.includes(`Target: ${run.projectId} (emulator)`), true, `The output should name the stack it hit: ${run.output}`);
  });

  test('auth-set-claims-with-production-asks-for-the-live-stack', async (t) => {
    const run = await runWithProduction(t, AUTH_PATH, ['auth:set-claims', '_test-uid', '{"admin":true}']);

    assert.strictEqual(run.emulator, false, 'auth:set-claims --production should have initialized against live');
    assert.strictEqual(run.output.includes('production'), true, `The output should name the stack it hit: ${run.output}`);
  });

  test('a-read-subcommand-follows-the-same-emulator-default', async (t) => {
    const uid = '_test-stack-choice-read';
    await ownUser(t, uid);
    const run = await runByDefault(t, AUTH_PATH, ['auth:get', uid]);

    assert.strictEqual(run.output.includes(`"uid": "${uid}"`), true, `auth:get answers the user only the emulator holds: ${run.output}`);
  });

  test('a-read-subcommand-reaches-live-with-production', async (t) => {
    const run = await runWithProduction(t, AUTH_PATH, ['auth:get', '_test-uid']);

    assert.strictEqual(run.emulator, false, 'auth:get --production should hit live');
  });
});
