/**
 * Test: the per-IP daily signup cap, targets.backend.auth.signup.maxPerIpPerDay.
 * Its default has one home, the config schema, which resolves it and never
 * writes it into a brand file.
 */
const path = require('path');
const jetpack = require('fs-jetpack');
const { loadConfig, missingDefaults } = require('../../lib/_shared-config.js');
const { writeJson } = require('../../../dist/vendor/devkit/write-json.js');
const { resolveSignupLimit } = require('../../../dist/omega/events/auth/utils.js');
const { loadHandler } = require('../../../dist/omega/libraries/load-handler.js');
const beforeCreate = loadHandler(require.resolve('../../../dist/omega/events/auth/before-create.js'));
const assert = require('node:assert/strict');
const { describe, test, mkTmp } = require('@omega.js/backend/test');
const { ownFirestore } = require('../../lib/_own-firestore.js');
const { ownOmega, ownContext } = require('../../lib/_own-omega.js');
const { failWrites } = require('../../lib/_firestore-faults.js');

/**
 * A brand on disk with a backend target, its own file holding `targetsBackend`,
 * loaded through the real backend loader. Hands back the resolved config and
 * the heal list the manage walk would write into the brand's file.
 */
function loadBrand(targetsBackend) {
  const root = mkTmp('omega-signup-limit-');
  const brandFile = {
    brand: { id: 'acme', name: 'Acme', url: 'https://acme.test' },
    targets: { backend: { type: 'backend', ...targetsBackend } },
  };

  writeJson(path.join(root, 'config', 'omega.json5'), brandFile);

  try {
    return {
      config: loadConfig(root, 'backend', { record: false }).config,
      heal: missingDefaults(brandFile, 'backend'),
    };
  } finally {
    jetpack.remove(root);
  }
}

const LIMIT = 2;

/**
 * A backend capping signups at LIMIT, over a project of the case's own on the emulator.
 * `signUp()` is one signup from the one address, through the real before-create and its
 * real counter, and answers what it threw, if anything.
 */
async function ownBackend() {
  const { admin } = await ownFirestore();
  const omega = ownOmega({ admin, config: { auth: { signup: { maxPerIpPerDay: LIMIT } } } });

  return {
    admin,
    HttpsError: omega.firebase.functions.auth.HttpsError,
    signUp: () => beforeCreate({
      ctx: ownContext(omega).ctx,
      omega,
      user: { uid: 'user-647', email: 'someone@example.com' },
      context: { ipAddress: '203.0.113.7' },
    }).catch((e) => e),
  };
}

describe('resolveSignupLimit(): per-IP daily signup cap from config', () => {
  test('a-brand-that-sets-the-cap-gets-it', async () => {
    const { config } = loadBrand({ auth: { signup: { maxPerIpPerDay: 5 } } });

    assert.strictEqual(resolveSignupLimit(config), 5, 'the brand\'s own cap is the limit');
  });

  test('no-cap-set-is-the-schema-default-and-no-brand-file-gains-it', async () => {
    const { config, heal } = loadBrand({});

    assert.strictEqual(config.auth?.signup?.maxPerIpPerDay, 2, 'the schema default resolves into the loaded config');
    assert.strictEqual(resolveSignupLimit(config), 2, 'the limit is the value the config carries');
    assert.strictEqual(JSON.stringify(heal).includes('maxPerIpPerDay'), false, `the manage heal never writes the cap into a brand file: ${JSON.stringify(heal)}`);
  });

  test('configured-value-wins', async () => {
    assert.strictEqual(resolveSignupLimit({ auth: { signup: { maxPerIpPerDay: 25 } } }), 25);
    assert.strictEqual(resolveSignupLimit({ auth: { signup: { maxPerIpPerDay: 1 } } }), 1);
  });

  // The gate's catch must not swallow everything consume() can throw. A
  // Firestore outage, a programmer error, a 500 of any kind sold to the caller
  // as "too many signups from this IP" is a diagnosis nobody can act on, and
  // one that quietly tells a legitimate user to wait a day.
  test('a failure that is not a rate limit is never sold as one', async () => {
    const { admin, HttpsError, signUp } = await ownBackend();
    failWrites(admin, (docPath) => docPath.startsWith('usage/'));

    const thrown = await signUp();

    assert.match(thrown.message, /^Firestore write to usage\/203\.0\.113\.7 failed/, 'the original error propagates');
    assert.strictEqual(thrown.code, 500);
    assert.strictEqual(thrown instanceof HttpsError, false, 'not converted into an auth HttpsError');
  });

  test('the signup past the cap is blocked as resource-exhausted', async () => {
    const { HttpsError, signUp } = await ownBackend();

    for (let n = 1; n <= LIMIT; n++) {
      assert.strictEqual(await signUp(), undefined, `signup ${n} of ${LIMIT} goes through`);
    }

    const thrown = await signUp();

    assert.strictEqual(thrown instanceof HttpsError, true, 'a rate limit is the one thing this catch is for');
    assert.strictEqual(thrown.code, 'resource-exhausted');
  });
});
