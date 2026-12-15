// Build-layer tests for lib/auth-persistence.js `resolve()`: WHICH strategy a boot settles on.
// The managers are plain objects and `available()` is stubbed, so the production
// default is provable with no Electron and no call into this box's OS keychain.
// The real-instance half lives in the main suite, under the forced test-mode strategy.

const path = require('path');
const assert = require('node:assert/strict');
const { describe, test, ownEnv, captureConsole } = require('@omega.js/desktop/test');

const authPersistence = require(path.join(__dirname, '..', '..', '..', 'dist', 'lib', 'auth-persistence.js'));

// Stand in for the OS vault, counting every time the boot asks it anything.
function stubSafeStorage() {
  const calls = { available: 0 };
  const strategy = authPersistence._strategies.safeStorage;
  const original = strategy.available;
  strategy.available = async () => { calls.available += 1; return true; };
  return { calls, restore: () => { strategy.available = original; } };
}

describe('auth-persistence resolve(): the production default, and the test-mode override', () => {
  test('a production omega instance with no config still picks safeStorage; an unknown name warns to null', async (t) => {
    const vault = stubSafeStorage();
    // resolve() reports on the module logger, read from the console it writes to.
    const lines = captureConsole(t, ['log', 'warn']);
    try {
      const active = await authPersistence.resolve({ config: {}, isTesting: () => false });
      assert.strictEqual(active.name, 'safeStorage');
      assert.strictEqual(vault.calls.available, 1);

      const unknown = await authPersistence.resolve({
        config:    { omega: { authPersistence: 'does-not-exist' } },
        isTesting: () => false,
      });
      assert.strictEqual(unknown, null);
      assert.match(lines.join('\n'), /unknown authPersistence strategy "does-not-exist"/);
    } finally {
      vault.restore();
      authPersistence._active = null;
    }
  });

  test('a testing omega instance gets none before any config read, and the vault is never asked', async (t) => {
    const vault = stubSafeStorage();
    const lines = captureConsole(t, ['log', 'warn']);
    try {
      // An explicit consumer value too: the boot layer boots the brand's REAL config.
      const active = await authPersistence.resolve({
        config:    { omega: { authPersistence: 'safeStorage' } },
        isTesting: () => true,
      });
      assert.strictEqual(active, null);
      assert.strictEqual(authPersistence.getActive(), null);
      assert.strictEqual(vault.calls.available, 0);
      assert.match(lines.join('\n'), /auth persistence: none \(test mode\)/);
    } finally {
      vault.restore();
      authPersistence._active = null;
    }
  });

  test('the boot lane is a test run too: the lane variable answers, over the word baked into its production artifact', async (t) => {
    const { isTesting, ENVIRONMENT_VAR } = require('../../../dist/vendor/config/environment.js');
    const vault = stubSafeStorage();
    const lines = captureConsole(t, ['log', 'warn']);
    try {
      // The app under test is the consumer's PRODUCTION bundle, so its config carries
      // `production`; the runner spawned it with the one input, which main.js leaves
      // alone, so the real isTesting() answers the lane, not the bake.
      const env = ownEnv({ [ENVIRONMENT_VAR]: 'testing' });
      const omega = {
        config: { environment: 'production', omega: { authPersistence: 'safeStorage' } },
        isTesting() { return isTesting.call(this, { env }); },
      };
      assert.strictEqual(omega.isTesting(), true);

      const active = await authPersistence.resolve(omega);
      assert.strictEqual(active, null);
      assert.strictEqual(vault.calls.available, 0);
      assert.match(lines.join('\n'), /auth persistence: none \(test mode\)/);
    } finally {
      vault.restore();
      authPersistence._active = null;
    }
  });
});
