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
const { describe, test, emulator, mkTmp } = require('@omega.js/backend/test');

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

// A signup event driven straight through the REAL before-create, with ONE seam:
// what the usage counter does when the gate calls it. That is the whole subject
// — whether a failure that is not a rate limit is still SOLD as one.
class HttpsError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'HttpsError';
    this.code = code;
  }
}

function runBeforeCreate(consume) {
  const lines = [];
  const record = (...args) => lines.push(args.join(' '));

  const counter = {
    configure: () => counter,
    forKey: () => counter,
    consume: consume,
  };

  const omega = { config: { auth: { signup: { maxPerIpPerDay: 2 } } }, firebase: { functions: { auth: { HttpsError } } } };

  const ctx = {
    usage: counter,
    log: record,
    debug: record,
    warn: record,
    error: record,
    report: (e, options) => {
      const error = e instanceof Error ? e : new Error(e);
      error.code = (options || {}).code || 500;
      return error;
    },
  };

  return beforeCreate({
    ctx,
    omega,
    user: { uid: 'user-647', email: 'someone@example.com' },
    context: { ipAddress: '203.0.113.7' },
  });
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
    const { ctx } = await emulator();
    const boom = Object.assign(new Error('Firestore unavailable'), { code: 500 });

    const thrown = await runBeforeCreate(async () => { throw boom; }).catch((e) => e);

    assert.strictEqual(thrown, boom, 'the original error propagates untouched');
    assert.strictEqual(thrown.name, 'Error', 'not converted into an auth HttpsError');
  });

  test('a real 429 still blocks the signup as resource-exhausted', async () => {
    const refusal = Object.assign(new Error('You have used all 2 of your signups'), { code: 429 });

    const thrown = await runBeforeCreate(async () => { throw refusal; }).catch((e) => e);

    assert.strictEqual(thrown.name, 'HttpsError', 'a rate limit is the one thing this catch is for');
    assert.strictEqual(thrown.code, 'resource-exhausted');
  });
});
