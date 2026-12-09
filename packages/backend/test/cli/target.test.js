/**
 * Test: which stack a backend CLI subcommand talks to. EVERY backend CLI
 * subcommand targets the EMULATOR by default, reads and writes alike;
 * `--production` is the only opt-in to touch live, and a habitual `--emulator`
 * names the default. Two layers: the resolver itself (pure), then the two
 * command classes asking it, with `initFirebase` swapped for a recorder since
 * the real one would reach for a service account and a live project.
 *
 * Run (from packages/backend): npm test -- test/cli/target.test.js
 */
const { resolveTarget } = require('../../dist/cli/utils/target.js');
const assert = require('node:assert/strict');
const { describe, test, captureWrites } = require('@omega.js/backend/test');

const FIREBASE_INIT_PATH = require.resolve('../../dist/cli/commands/firebase-init.js');
const FIRESTORE_PATH = require.resolve('../../dist/cli/commands/firestore.js');
const AUTH_PATH = require.resolve('../../dist/cli/commands/auth.js');

// A firebase-admin stand-in: the writes the subcommands make, recorded.
function recordingAdmin() {
  const writes = [];

  return {
    writes,
    firestore: () => ({
      doc: (docPath) => ({
        set: async (data, options) => writes.push({ op: 'set', docPath, data, options }),
        delete: async () => writes.push({ op: 'delete', docPath }),
      }),
    }),
    auth: () => ({
      getUser: async (uid) => ({ uid, email: null, toJSON: () => ({ uid }) }),
      getUserByEmail: async (email) => ({ uid: 'uid-for-email', email, toJSON: () => ({ email }) }),
      setCustomUserClaims: async (uid, claims) => writes.push({ op: 'set-claims', uid, claims }),
      deleteUser: async (uid) => writes.push({ op: 'delete-user', uid }),
    }),
  };
}

// Run a CLI subcommand with the Firebase door swapped for a recorder, capturing
// both the target it asked for and everything it printed.
async function runSubcommand(t, commandPath, args, argv) {
  const originalInit = require.cache[FIREBASE_INIT_PATH];
  const admin = recordingAdmin();
  const asked = [];

  require.cache[FIREBASE_INIT_PATH] = {
    id: FIREBASE_INIT_PATH,
    filename: FIREBASE_INIT_PATH,
    loaded: true,
    exports: {
      initFirebase: (options) => {
        asked.push(options);
        return { admin, projectId: options.emulator ? 'demo-fixture' : 'live-fixture' };
      },
      resolveProjectId: () => 'demo-fixture',
    },
  };

  // Drop the command module so it re-requires the stubbed door.
  delete require.cache[commandPath];
  const Command = require(commandPath);

  try {
    const main = {
      firebaseProjectPath: __dirname,
      argv: { _: args, ...argv },
      options: {},
    };

    const writes = captureWrites(t);
    await new Command(main).execute();
    writes.stop();

    return { emulator: asked[0]?.emulator, output: writes.stdout.join(''), writes: admin.writes };
  } finally {
    delete require.cache[commandPath];
    if (originalInit) {
      require.cache[FIREBASE_INIT_PATH] = originalInit;
    } else {
      delete require.cache[FIREBASE_INIT_PATH];
    }
  }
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

  test('firestore-set-asks-for-the-emulator-with-no-flag', async (t) => {
    const run = await runSubcommand(t, FIRESTORE_PATH, ['firestore:set', 'users/_test-target', '{"a":1}'], {});

    assert.strictEqual(run.emulator, true, 'firestore:set should have initialized against the emulator');
    assert.strictEqual(run.writes.length, 1, 'The document should have been written');
    assert.strictEqual(run.output.includes('emulator'), true, `The output should name the stack it hit: ${run.output}`);
  });

  test('firestore-set-with-production-asks-for-the-live-stack', async (t) => {
    const run = await runSubcommand(t, FIRESTORE_PATH, ['firestore:set', 'users/_test-target', '{"a":1}'], { production: true });

    assert.strictEqual(run.emulator, false, 'firestore:set --production should have initialized against live');
    assert.strictEqual(run.output.includes('production'), true, `The output should name the stack it hit: ${run.output}`);
  });

  test('auth-set-claims-asks-for-the-emulator-with-no-flag', async (t) => {
    const run = await runSubcommand(t, AUTH_PATH, ['auth:set-claims', '_test-uid', '{"admin":true}'], {});

    assert.strictEqual(run.emulator, true, 'auth:set-claims should have initialized against the emulator');
    assert.strictEqual(run.writes.length, 1, 'The claims should have been set');
    assert.strictEqual(run.output.includes('emulator'), true, `The output should name the stack it hit: ${run.output}`);
  });

  test('auth-set-claims-with-production-asks-for-the-live-stack', async (t) => {
    const run = await runSubcommand(t, AUTH_PATH, ['auth:set-claims', '_test-uid', '{"admin":true}'], { production: true });

    assert.strictEqual(run.emulator, false, 'auth:set-claims --production should have initialized against live');
    assert.strictEqual(run.output.includes('production'), true, `The output should name the stack it hit: ${run.output}`);
  });

  test('a-read-subcommand-follows-the-same-emulator-default', async (t) => {
    const run = await runSubcommand(t, AUTH_PATH, ['auth:get', '_test-uid'], {});

    assert.strictEqual(run.emulator, true, 'auth:get should default to the emulator like everything else');
  });

  test('a-read-subcommand-reaches-live-with-production', async (t) => {
    const run = await runSubcommand(t, AUTH_PATH, ['auth:get', '_test-uid'], { production: true });

    assert.strictEqual(run.emulator, false, 'auth:get --production should hit live');
  });
});
