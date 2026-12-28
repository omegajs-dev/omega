/**
 * Test: the gate of a new account: the per-IP daily signup cap,
 * targets.backend.auth.signup.maxPerIpPerDay, whose default has one home, the config
 * schema, what counts toward it, and whom the lines of a sign-up name.
 */
const path = require('path');
const jetpack = require('fs-jetpack');
const { loadConfig } = require('../../lib/_shared-config.js');
const { writeJson } = require('../../../dist/vendor/devkit/write-json.js');
const events = require('../../../dist/omega/events.js');
const { resolveSignupLimit } = require('../../../dist/omega/events/auth/utils.js');
const { loadHandler } = require('../../../dist/omega/libraries/load-handler.js');
const BEFORE_CREATE = require.resolve('../../../dist/omega/events/auth/before-create.js');
const beforeCreate = loadHandler(BEFORE_CREATE);
const assert = require('node:assert/strict');
const { describe, test, mkTmp, writeTree } = require('@omega.js/backend/test');
const { ownFirestore } = require('../../lib/_own-firestore.js');
const { ownOmega, ownContext } = require('../../lib/_own-omega.js');
const { failWrites } = require('../../lib/_firestore-faults.js');
const { recordLines, frontsOf } = require('../../lib/_request-lines.js');

/**
 * A brand on disk with a backend target, its own file holding `targetsBackend`,
 * loaded through the real backend loader. Hands back the resolved config.
 */
function loadBrand(targetsBackend) {
  const root = mkTmp('omega-signup-limit-');

  writeJson(path.join(root, 'config', 'omega.json5'), {
    brand: { id: 'acme', name: 'Acme', url: 'https://acme.test' },
    targets: { backend: { type: 'backend', ...targetsBackend } },
  });

  try {
    return loadConfig(root, 'backend').config;
  } finally {
    jetpack.remove(root);
  }
}

const LIMIT = 2;
const IP = '203.0.113.7';

// The brand's own hook, which writes down each account it was asked about
const HOOK = `export default async ({ omega, user }) => {
  omega.hookAsked = [...(omega.hookAsked || []), user.uid];
};
`;

const UID = 'user-647';

/** What the trigger is handed of a sign-up of `email` from `ip`, `sentAgo` milliseconds after Google sent the call. */
const signUpOf = ({ email = 'someone@example.com', ip = IP, sentAgo = 0 } = {}) => ({
  user: { uid: UID, email },
  // Google names the time in this form
  context: { ipAddress: ip, timestamp: new Date(Date.now() - sentAgo).toUTCString() },
});

/**
 * A backend capping signups at LIMIT, over a project of the case's own on the emulator.
 * `signUp()` is one signup, as signUpOf() takes it, through the real before-create and its
 * real counter, and answers what it threw, if anything. `counted()` is how many of today's
 * signups count.
 */
async function ownBackend() {
  const { admin, read } = await ownFirestore();
  const omega = ownOmega({ admin, config: { auth: { signup: { maxPerIpPerDay: LIMIT } } }, cwd: writeTree({ 'hooks/auth/before-create.js': HOOK }, 'omega-gate-') });

  return {
    admin,
    omega,
    HttpsError: omega.firebase.functions.https.HttpsError,
    counted: async () => (await read(`usage/${IP}`))?.signups.daily ?? 0,
    signUp: (of) => beforeCreate({ ctx: ownContext(omega).ctx, omega, ...signUpOf(of) }).catch((e) => e),
  };
}

describe('resolveSignupLimit(): per-IP daily signup cap from config', () => {
  test('a-brand-that-sets-the-cap-gets-it', async () => {
    const config = loadBrand({ auth: { signup: { maxPerIpPerDay: 5 } } });

    assert.strictEqual(resolveSignupLimit(config), 5, 'the brand\'s own cap is the limit');
  });

  test('no-cap-set-is-the-schema-default', async () => {
    const config = loadBrand({});

    assert.strictEqual(config.auth?.signup?.maxPerIpPerDay, 2, 'the schema default resolves into the loaded config');
    assert.strictEqual(resolveSignupLimit(config), 2, 'the limit is the value the config carries');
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
    assert.strictEqual(thrown instanceof HttpsError, false, 'not converted into an HttpsError');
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

  test('one network is one caller: its addresses share the cap', async () => {
    const { signUp } = await ownBackend();

    assert.strictEqual(await signUp({ ip: '2001:db8:1:2::1' }), undefined);
    assert.strictEqual(await signUp({ ip: '2001:db8:1:2::2' }), undefined);

    assert.strictEqual((await signUp({ ip: '2001:db8:1:2::3' }))?.code, 'resource-exhausted');
    assert.strictEqual(await signUp({ ip: '2001:db8:1:3::1' }), undefined, 'another network has its own');
  });
});

describe('what counts toward the cap', () => {
  test('a throwaway address is refused, and counts nothing', async () => {
    const { HttpsError, signUp, counted, omega } = await ownBackend();

    const thrown = await signUp({ email: 'someone@mailinator.com' });

    assert.strictEqual(thrown instanceof HttpsError, true, `refused, not ${thrown}`);
    assert.strictEqual(await counted(), 0);
    assert.strictEqual(omega.hookAsked, undefined, 'and the brand is not asked about it');
  });

  test('a call Google sent 7 seconds ago counts nothing, for Google has given up on it, and the brand\'s hook still runs', async () => {
    const { signUp, counted, omega } = await ownBackend();

    assert.strictEqual(await signUp({ sentAgo: 7000 }), undefined, 'it is not refused');

    assert.strictEqual(await counted(), 0);
    assert.deepStrictEqual(omega.hookAsked, [UID]);
    assert.strictEqual(await signUp(), undefined);
    assert.strictEqual(await counted(), 1, 'a call just sent counts');
  });
});

describe('whom the lines of a sign-up name', () => {
  const SIGN_UPS = {
    'one that is counted': { before: 0, says: 'Usage.count()', code: undefined },
    'one past the cap, which is refused': { before: LIMIT, says: 'Client error (429)', code: 'resource-exhausted' },
  };

  for (const [what, { before, says, code }] of Object.entries(SIGN_UPS)) {
    test(`${what}: its account, on each line, the counter's too`, async (t) => {
      const { omega, signUp } = await ownBackend();
      for (let n = 0; n < before; n++) await signUp();
      const written = recordLines(t);

      const thrown = await events.run(omega, BEFORE_CREATE, signUpOf()).catch((e) => e);
      const { lines } = written();

      assert.strictEqual(thrown?.code, code);
      assert.ok(lines.some((line) => line.includes(says)), `a line says "${says}": ${lines.join('\n')}`);
      assert.deepStrictEqual(lines.filter((line) => frontsOf([line])[0].uid !== UID), []);
    });
  }
});
