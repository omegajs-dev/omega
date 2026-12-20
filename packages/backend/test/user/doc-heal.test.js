/**
 * Test: a missing user doc heals at sign-in.
 *
 * An auth user whose `users/{uid}` is gone would stay unauthenticated forever. The heal
 * sits in authenticate()'s token lane, the one seam every signed-in surface passes
 * through, and recreates the doc auth:on-create would have written, from the auth
 * record and nothing else.
 *
 * Nothing is stubbed: real Auth users in the emulator, real ID tokens, the real handlers
 * and HTTP surface. The accounts are IMPORTED so their creationTime can sit on either
 * side of the signup window.
 */

const { loadHandler } = require('../../dist/omega/libraries/load-handler.js');
const onCreate = loadHandler(require.resolve('../../dist/omega/events/auth/on-create.js'));
const beforeSignIn = loadHandler(require.resolve('../../dist/omega/events/auth/before-signin.js'));
const { buildUserDoc, healUserDoc, HEAL_TAG } = require('../../dist/omega/libraries/user-doc.js');
const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess } = require('@omega.js/backend/test');
const Context = require('../../dist/omega/context.js');

// The 1st-gen EventContext shape for a user creation — what the trigger hands the
// handler, forwarded straight to its debug line and the consumer hook.
const EVENT_CONTEXT = {
  eventType: 'providers/firebase.auth/eventTypes/user.create',
  resource: { service: 'firebaseauth.googleapis.com' },
};

// The AuthEventContext a blocking sign-in handler receives — it writes the caller's
// ip/agent/locale onto the doc as activity.
const SIGNIN_CONTEXT = {
  ipAddress: '203.0.113.10',
  userAgent: 'omega-heal-suite',
  locale: 'en-US',
  eventType: 'providers/cloud.auth/eventTypes/user.beforeSignIn',
};

/**
 * A REAL ID token for a uid, the way a browser sign-in gets one: a custom token
 * from the admin SDK, exchanged for an ID token at the auth emulator's own
 * identitytoolkit endpoint. The token authenticate() verifies is the one Firebase
 * Auth issued, not a hand-built JWT.
 */
async function mintIdToken(omega, uid) {
  const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST;

  if (!authHost) {
    throw new Error('FIREBASE_AUTH_EMULATOR_HOST is unset — this suite needs the auth emulator');
  }

  const customToken = await omega.firebase.admin.auth().createCustomToken(uid);
  const response = await fetch(`http://${authHost}/identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=fake-api-key`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: customToken, returnSecureToken: true }),
  });

  const body = await response.json();

  if (!body.idToken) {
    throw new Error(`the auth emulator refused the custom token: ${JSON.stringify(body)}`);
  }

  return body.idToken;
}

// A context carrying the token the way a request does — the Authorization header
// authenticate() reads.
function contextFor(omega, idToken) {
  return new Context(omega, {
    req: { headers: { authorization: `Bearer ${idToken}` } },
  }, { functionName: 'omega_api' });
}

// Every leaf path in a doc, sorted: the SHAPE, free of the values that differ
// between two builds of the same record (api keys, uuids, timestamps).
function shapeOf(value, prefix) {
  prefix = prefix || '';

  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return [prefix];
  }

  return Object.keys(value)
    .flatMap((key) => shapeOf(value[key], prefix ? `${prefix}.${key}` : key))
    .sort();
}

/**
 * The broken state this whole issue is about: a real account, established long
 * ago, with no user doc.
 *
 * Imported rather than created, for the two things the heal reads off the record:
 * a creationTime OUTSIDE the signup window (a brand-new account is on-create's,
 * not the heal's) and real federated providerData (an anonymous account gets no
 * doc anywhere). Auth's import path fires no user-creation trigger either, so
 * nothing races the heal into writing a doc of its own.
 */
async function agedAuthUser(omega, uid, options) {
  options = options || {};

  const admin = omega.firebase.admin;
  const email = `${uid}@example.com`;
  const ageMs = typeof options.ageMs === 'number' ? options.ageMs : 30 * 24 * 60 * 60 * 1000;
  const created = new Date(Date.now() - ageMs);

  await admin.auth().deleteUser(uid).catch(() => {});

  const result = await admin.auth().importUsers([{
    uid: uid,
    email: email,
    displayName: 'Aged Persona',
    metadata: { creationTime: created.toUTCString(), lastSignInTime: created.toUTCString() },
    providerData: options.anonymous ? [] : [{
      uid: email,
      email: email,
      displayName: 'Aged Persona',
      providerId: 'google.com',
    }],
  }]);

  if (result.failureCount) {
    throw new Error(`importUsers refused ${uid}: ${JSON.stringify(result.errors)}`);
  }

  await admin.firestore().doc(`users/${uid}`).delete();

  return admin.auth().getUser(uid);
}

// An account created RIGHT NOW, with its doc still to come: the signup window the
// heal stands down inside. Imported so the trigger stays out of the test's way —
// this suite drives the on-create handler itself.
async function freshAuthUser(omega, uid) {
  return agedAuthUser(omega, uid, { ageMs: 0 });
}

// The real auth:on-create handler, run on a real Auth record — how this suite
// gets the doc a signup writes without waiting on trigger timing.
async function runOnCreate(omega, authUser) {
  return onCreate({
    omega: omega,
    ctx: new Context(omega, {}, { functionName: 'omega_authOnCreate' }),
    user: authUser,
    context: EVENT_CONTEXT,
  });
}

// Leave nothing behind: the auth user goes (its on-delete takes the doc), then
// the doc itself in case the account never had a trigger to fire.
async function cleanup(omega, uid) {
  const admin = omega.firebase.admin;

  await admin.auth().deleteUser(uid).catch(() => {});
  await admin.firestore().doc(`users/${uid}`).delete().catch(() => {});
}

describe('a missing user doc heals at sign-in (idempotent, order-proof)', () => {
  test('a-signed-in-user-with-a-doc-is-never-rewritten', async () => {
    const { accounts, firestore, omega } = await emulator();
    const uid = accounts.basic.uid;
    const idToken = await mintIdToken(omega, uid);

    // Snapshot AFTER the sign-in that minted the token: the pin is on the
    // authentication, not on what a sign-in itself is entitled to update.
    const before = await firestore.get(`users/${uid}`);

    assert.ok(before?.auth?.uid, `precondition: users/${uid} should already exist`);

    const ctx = contextFor(omega, idToken);
    const user = await ctx.authenticate();

    assert.strictEqual(user.authenticated, true, 'a persona with a doc authenticates');
    assert.strictEqual(user.auth.uid, uid, 'the authenticated uid is the token subject');

    const after = await firestore.get(`users/${uid}`);

    assert.deepStrictEqual(after, before, 'authenticating a user who HAS a doc must write nothing');
  });

  test('a-missing-doc-is-recreated-at-signin', async () => {
    const { firestore, omega } = await emulator();
    const uid = '_test-heal-missing-doc';

    try {
      const authUser = await agedAuthUser(omega, uid);
      const idToken = await mintIdToken(omega, uid);

      assert.strictEqual(await firestore.get(`users/${uid}`), null, 'precondition: the doc is missing');

      const ctx = contextFor(omega, idToken);
      const user = await ctx.authenticate();

      assert.strictEqual(user.authenticated, true, 'the healed caller authenticates on the same request');

      const healed = await firestore.get(`users/${uid}`);

      assert.ok(healed, 'the doc exists again');
      assert.strictEqual(healed.auth.uid, uid, 'the doc carries its uid');
      assert.strictEqual(healed.auth.email, authUser.email, 'the doc carries the Auth email');
      assert.ok(healed.api?.privateKey, 'the doc carries a generated api key, like a signup doc');
      assert.strictEqual(healed.metadata.tag, HEAL_TAG, 'the doc says out loud that it was healed');

      // An account this old signed up long ago: re-running the signup flow at
      // it (welcome emails, affiliate credit, marketing sync) is not a heal
      assert.strictEqual(healed.flags.signupProcessed, true, 'a healed account is not sent back through signup');

      // The shape is auth:on-create's, not a second hand-rolled one
      const born = buildUserDoc({ ctx, user: authUser, tag: 'auth:on-create' });

      assert.deepStrictEqual(shapeOf(healed), shapeOf(born), 'the healed doc has the shape a signup writes');
      assert.deepStrictEqual(healed.metadata.created, born.metadata.created, 'metadata.created comes from the Auth record');
    } finally {
      await cleanup(omega, uid);
    }
  });

  test('a-built-doc-is-created-at-its-account-s-whole-second-rounded-down', async () => {
    const { omega } = await emulator();
    const user = { uid: 'uid-late-second', email: 'late@example.com', metadata: { creationTime: '2024-01-15T10:20:30.900Z' } };

    const { metadata } = buildUserDoc({ ctx: new Context(omega), user, tag: 'auth:on-create' });

    assert.deepStrictEqual(metadata.created, { timestamp: '2024-01-15T10:20:30.000Z', timestampUNIX: 1705314030 });
  });

  test('the-doc-a-signin-leaves-behind-is-healed-not-trusted', async () => {
    const { firestore, omega } = await emulator();
    const uid = '_test-heal-signin-residue';

    try {
      const authUser = await agedAuthUser(omega, uid);
      const idToken = await mintIdToken(omega, uid);

      // The REAL blocking handler every sign-in runs through: it merge-writes
      // activity onto users/{uid}, so a doc-less account reaches authenticate()
      // carrying a doc that is not an account.
      await beforeSignIn({
        omega: omega,
        ctx: new Context(omega, {}, { functionName: 'omega_authBeforeSignIn' }),
        user: authUser,
        context: SIGNIN_CONTEXT,
      });

      const residue = await firestore.get(`users/${uid}`);

      assert.ok(residue, 'precondition: the sign-in left a doc');
      assert.strictEqual(residue.auth, undefined, 'precondition: that doc is not an account');

      const user = await contextFor(omega, idToken).authenticate();

      assert.strictEqual(user.authenticated, true, 'a caller whose doc is nothing but sign-in residue is healed and authenticated');

      const healed = await firestore.get(`users/${uid}`);

      assert.strictEqual(healed.auth.uid, uid, 'the residue is healed into a real account doc');
      assert.strictEqual(healed.activity.geolocation.ip, SIGNIN_CONTEXT.ipAddress, 'the heal keeps what the sign-in already wrote');
      assert.ok(healed.api?.privateKey, 'the account gets the api keys it never had');
    } finally {
      await cleanup(omega, uid);
    }
  });

  test('a-stored-firestore-timestamp-survives-the-heal-as-one', async () => {
    const { omega } = await emulator();
    const uid = '_test-heal-timestamp';
    const admin = omega.firebase.admin;
    const stored = admin.firestore.Timestamp.fromMillis(1700000000000);

    try {
      await agedAuthUser(omega, uid);
      await admin.firestore().doc(`users/${uid}`).set({ metadata: { created: stored } });

      await healUserDoc({ ctx: new Context(omega), admin, uid });

      const { metadata } = (await admin.firestore().doc(`users/${uid}`).get()).data();

      assert.deepStrictEqual(metadata.created, stored, 'the Timestamp itself, not one joined with the new doc\'s pair');
      assert.strictEqual(metadata.tag, HEAL_TAG, 'on a doc the heal did write');
    } finally {
      await cleanup(omega, uid);
    }
  });

  test('on-create-then-heal-converges-without-clobbering', async () => {
    const { firestore, omega } = await emulator();
    const uid = '_test-heal-race-create-first';

    try {
      await runOnCreate(omega, await agedAuthUser(omega, uid));

      // Age the doc the way the live database ages one: a leaf the schema
      // gained after this account signed up. Reshaping those is the manual
      // users migration's job alone: a heal that finds a real doc must leave
      // it exactly as it is, drift included.
      const admin = omega.firebase.admin;

      await admin.firestore().doc(`users/${uid}`)
        .update({ 'subscription.trial.claimed': admin.firestore.FieldValue.delete() });

      const born = await firestore.get(`users/${uid}`);

      assert.strictEqual(born.metadata.tag, 'auth:on-create', 'precondition: on-create wrote the doc');
      assert.strictEqual(born.subscription.trial.claimed, undefined, 'precondition: the doc is missing a schema leaf');

      const ctx = new Context(omega, {}, { functionName: 'omega_api' });
      const returned = await healUserDoc({
        ctx: ctx,
        admin: omega.firebase.admin,
        uid: uid,
      });

      const after = await firestore.get(`users/${uid}`);

      assert.deepStrictEqual(after, born, 'a heal arriving second must leave on-create\'s doc exactly as it is');
      assert.strictEqual(returned.api.privateKey, born.api.privateKey, 'the heal reports the doc that survived');
      assert.strictEqual(after.metadata.tag, 'auth:on-create', 'the tag still names the seam that created it');
    } finally {
      await cleanup(omega, uid);
    }
  });

  test('heal-then-on-create-converges-without-duplicating', async () => {
    const { firestore, omega } = await emulator();
    const uid = '_test-heal-race-heal-first';

    try {
      // An established account whose doc went missing, healed first
      const authUser = await agedAuthUser(omega, uid);
      const ctx = new Context(omega, {}, { functionName: 'omega_api' });

      await healUserDoc({
        ctx: ctx,
        admin: omega.firebase.admin,
        uid: uid,
      });

      const healed = await firestore.get(`users/${uid}`);

      assert.strictEqual(healed.metadata.tag, HEAL_TAG, 'precondition: the heal wrote the doc');

      // The trigger arrives afterward with the REAL Auth record it fires on
      await runOnCreate(omega, authUser);

      const after = await firestore.get(`users/${uid}`);

      assert.deepStrictEqual(after, healed, 'on-create arriving second must skip the doc the heal wrote');
      assert.strictEqual(after.api.privateKey, healed.api.privateKey, 'no second set of api keys was minted');
    } finally {
      await cleanup(omega, uid);
    }
  });

  test('a-healed-account-can-make-an-authenticated-request-immediately', async () => {
    const { http, firestore, omega } = await emulator();
    const uid = '_test-heal-authenticated-request';

    try {
      await agedAuthUser(omega, uid);
      const idToken = await mintIdToken(omega, uid);

      assert.strictEqual(await firestore.get(`users/${uid}`), null, 'precondition: the doc is missing');

      // A client of the case's own, sending the ID token as its Bearer header
      const signedIn = http.withPrivateKey(idToken);

      // The route is a normal authenticated read: the heal happens inside the
      // request that would otherwise answer 401
      const first = await signedIn.get('omega/user/subscription', {});

      assertSuccess(first, 'the request that healed the account also succeeds');
      assert.ok(Object.hasOwn(first.data, 'subscription'), 'the account answers with its subscription');
      const healed = await firestore.get(`users/${uid}`);
      assert.ok(healed, 'the doc exists after the request');

      const second = await signedIn.get('omega/user/subscription', {});

      assertSuccess(second, 'the next request succeeds too, healing nothing');
      assert.strictEqual((await firestore.get(`users/${uid}`)).metadata.tag, HEAL_TAG, 'the second request wrote no new doc');
    } finally {
      await cleanup(omega, uid);
    }
  });

  test('a-token-whose-account-is-gone-is-never-healed', async () => {
    const { firestore, omega } = await emulator();
    const uid = '_test-heal-deleted-account';

    try {
      await agedAuthUser(omega, uid);
      const idToken = await mintIdToken(omega, uid);

      // The account goes away while its token is still inside its hour
      await omega.firebase.admin.auth().deleteUser(uid);

      const ctx = contextFor(omega, idToken);
      const user = await ctx.authenticate();

      assert.strictEqual(user.authenticated, false, 'a deleted account does not authenticate');
      assert.strictEqual(await firestore.get(`users/${uid}`), null, 'the heal must never mint a doc with no auth user behind it');
    } finally {
      await cleanup(omega, uid);
    }
  });

  test('the-heal-refuses-a-uid-with-no-auth-user', async () => {
    const { firestore, omega } = await emulator();
    // The seam above cannot reach the heal for a deleted account: the
    // emulator's verifyIdToken refuses the token first. The guard itself
    // keeps an auth-less doc from being minted here, so it is pinned
    // directly: no auth user, no doc, ever.
    const uid = '_test-heal-no-auth-user';

    try {
      await omega.firebase.admin.firestore().doc(`users/${uid}`).delete();

      const ctx = new Context(omega, {}, { functionName: 'omega_api' });
      const healed = await healUserDoc({
        ctx: ctx,
        admin: omega.firebase.admin,
        uid: uid,
      });

      assert.strictEqual(healed, null, 'the heal reports nothing to heal');
      assert.strictEqual(await firestore.get(`users/${uid}`), null, 'no doc is written for a uid this project never authenticated');
    } finally {
      await cleanup(omega, uid);
    }
  });

  test('a-signup-still-in-flight-is-left-to-on-create', async () => {
    const { firestore, omega } = await emulator();
    // A brand-new account can make an authenticated request BEFORE
    // auth:on-create has run. A heal there would write the doc, and
    // on-create's "already exists" check would skip the account for good:
    // no consumer hook, ever, and an ordinary signup logged as out of sync.
    const uid = '_test-heal-signup-in-flight';

    try {
      const authUser = await freshAuthUser(omega, uid);
      const ctx = new Context(omega, {}, { functionName: 'omega_api' });

      const healed = await healUserDoc({
        ctx: ctx,
        admin: omega.firebase.admin,
        uid: uid,
      });

      assert.strictEqual(healed, null, 'the heal stands down inside the signup window');
      assert.strictEqual(await firestore.get(`users/${uid}`), null, 'the doc is still on-create\'s to write');

      // on-create arrives and does its FULL job, early return untaken
      await runOnCreate(omega, authUser);

      const born = await firestore.get(`users/${uid}`);

      assert.strictEqual(born.metadata.tag, 'auth:on-create', 'the signup doc is on-create\'s, tag and all');
      assert.strictEqual(born.flags.signupProcessed, false, 'a real new signup still has its signup flow ahead of it');
    } finally {
      await cleanup(omega, uid);
    }
  });

  test('a-signup-window-caller-with-residue-still-authenticates', async () => {
    const { firestore, omega } = await emulator();
    // The stand-down must still authenticate a signup in flight, whose doc
    // holds nothing but before-signin's activity: /user/signup itself
    // arrives this way, and its 30s poll for the doc sits behind that
    // authentication.
    const uid = '_test-heal-window-residue';

    try {
      const authUser = await freshAuthUser(omega, uid);
      const idToken = await mintIdToken(omega, uid);

      await beforeSignIn({
        omega: omega,
        ctx: new Context(omega, {}, { functionName: 'omega_authBeforeSignIn' }),
        user: authUser,
        context: SIGNIN_CONTEXT,
      });

      const residue = await firestore.get(`users/${uid}`);

      assert.ok(residue, 'precondition: the sign-in left a doc');
      assert.strictEqual(residue.auth, undefined, 'precondition: that doc is not an account yet');

      const user = await contextFor(omega, idToken).authenticate();

      assert.strictEqual(user.authenticated, true, 'a signup in flight authenticates on its residue, exactly as it did before the heal existed');

      const after = await firestore.get(`users/${uid}`);

      assert.strictEqual(after.auth, undefined, 'the heal still wrote nothing inside the window');
      assert.strictEqual(after.metadata.tag, undefined, 'nothing tagged this doc a heal');
    } finally {
      await cleanup(omega, uid);
    }
  });

  test('an-anonymous-account-is-never-given-a-doc', async () => {
    const { firestore, omega } = await emulator();
    // Anonymous accounts get no user doc anywhere in the framework: the heal
    // reads the record the same way auth:on-create does.
    const uid = '_test-heal-anonymous';

    try {
      const authUser = await agedAuthUser(omega, uid, { anonymous: true });

      assert.deepStrictEqual(authUser.providerData, [], 'precondition: the record has no provider behind it');

      const ctx = new Context(omega, {}, { functionName: 'omega_api' });
      const healed = await healUserDoc({
        ctx: ctx,
        admin: omega.firebase.admin,
        uid: uid,
      });

      assert.strictEqual(healed, null, 'the heal refuses an anonymous account');
      assert.strictEqual(await firestore.get(`users/${uid}`), null, 'no doc is written for one');
    } finally {
      await cleanup(omega, uid);
    }
  });
});
