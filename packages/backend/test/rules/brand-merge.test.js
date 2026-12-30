/**
 * Test: a brand TIGHTENS a framework rule by writing an ordinary match block.
 *
 * Firestore ORs `allow` across sibling match blocks, so a separate brand block
 * could only ever WIDEN access. The compiler folds a brand block into the
 * framework block with the same canonicalized path, ANDing the brand's
 * condition onto every op both declare.
 *
 * Each case compiles its own ruleset and loads it into its OWN emulator
 * project, so it is proven against the real Firestore rules engine.
 */
const { assertSucceeds, assertFails } = require('@firebase/rules-unit-testing');
const { compiledWith, environment } = require('../lib/_environment.js');
const { describe, test } = require('@omega.js/backend/test');

const UID = 'brand-merge-user';

/**
 * Seed the user doc (rules off), then hand back the signed-in client.
 * @param {object} env
 * @returns {Promise<object>}
 */
async function seedUser(env) {
  await env.withSecurityRulesDisabled(async (context) => {
    await context.firestore().doc(`users/${UID}`).set({
      auth: { uid: UID, email: `${UID}@example.com` },
      roles: {},
      xp: { total: 0 },
      streak: { days: 0 },
    });
  });

  return env.authenticatedContext(UID, { email: `${UID}@example.com` }).firestore();
}

/**
 * Seed an admin the same way, then hand back their signed-in client.
 * @param {object} env
 * @returns {Promise<object>}
 */
async function seedAdmin(env) {
  await env.withSecurityRulesDisabled(async (context) => {
    await context.firestore().doc('users/brand-merge-admin').set({ roles: { admin: true } });
  });

  return env.authenticatedContext('brand-merge-admin').firestore();
}

describe('Firestore rules: a brand match block merges into the framework block it names', () => {
  // The file every brand starts from: writing nothing changes nothing.
  test('the-shipped-seed-keeps-todays-behavior', async () => {
    const env = await environment('demo-merge-seed', compiledWith());

    try {
      const db = await seedUser(env);

      await assertSucceeds(db.doc(`users/${UID}`).set({ xp: { total: 500 } }, { merge: true }));
      await assertSucceeds(db.doc(`users/${UID}`).set({ streak: { days: 1 } }, { merge: true }));
      // The framework's own keys stay the framework's
      await assertFails(db.doc(`users/${UID}`).set({ roles: { admin: true } }, { merge: true }));
    } finally {
      await env.cleanup();
    }
  });

  // StudyMonkey's case: the brand protects `xp` in its own users block, and
  // the client write the framework alone allowed now dies.
  test('a-merged-brand-condition-denies-what-the-framework-alone-allowed', async () => {
    const env = await environment('demo-merge-tighten', compiledWith([
      '    match /users/{uid} {',
      '      allow create, update: if !isWritingAny([\'xp\']);',
      '    }',
    ].join('\n')));

    try {
      const db = await seedUser(env);

      await assertFails(db.doc(`users/${UID}`).set({ xp: { total: 500 } }, { merge: true }));
      // Fields are TOP-LEVEL: naming `xp` protects everything under it
      await assertFails(db.doc(`users/${UID}`).update({ 'xp.total': 500 }));
      // …and nothing else tightened: an untouched field still writes
      await assertSucceeds(db.doc(`users/${UID}`).set({ streak: { days: 1 } }, { merge: true }));
      // Reads are a different op: the brand said nothing about them
      await assertSucceeds(db.doc(`users/${UID}`).get());
    } finally {
      await env.cleanup();
    }
  });

  // A whole-rule gate needs no hook: an ordinary condition on the same op
  // does it.
  test('a-merged-condition-can-gate-the-whole-write-rule', async () => {
    const env = await environment('demo-merge-gate', compiledWith([
      '    match /users/{uid} {',
      '      allow create, update: if false;',
      '    }',
    ].join('\n')));

    try {
      const db = await seedUser(env);

      await assertFails(db.doc(`users/${UID}`).set({ streak: { days: 1 } }, { merge: true }));
      await assertSucceeds(db.doc(`users/${UID}`).get());
    } finally {
      await env.cleanup();
    }
  });

  // A brand's wildcard name is its own business: the block merges on the
  // PATH, and the compiler renames the variable inside the folded condition.
  test('a-brand-wildcard-name-canonicalizes-onto-the-framework-block', async () => {
    const env = await environment('demo-merge-wildcard', compiledWith([
      '    match /users/{userId} {',
      '      allow create, update: if isUser(userId) && !isWritingAny([\'xp\']);',
      '',
      '      match /journal/{entryId} {',
      '        allow read, write: if isUser(userId);',
      '      }',
      '    }',
    ].join('\n')));

    try {
      const db = await seedUser(env);

      // The renamed `userId` still resolves: a broken rename would error
      // and deny every write, so this succeeding IS the rename proof.
      await assertSucceeds(db.doc(`users/${UID}`).set({ streak: { days: 1 } }, { merge: true }));
      await assertFails(db.doc(`users/${UID}`).set({ xp: { total: 500 } }, { merge: true }));
      // The nested block spliced in and reads the renamed variable too
      await assertSucceeds(db.doc(`users/${UID}/journal/today`).set({ text: 'hello' }));
      await assertFails(db.doc('users/somebody-else/journal/today').set({ text: 'nope' }));
    } finally {
      await env.cleanup();
    }
  });

  // Paths the framework never declares are the brand's alone, and an op only
  // the brand declares appends: that op widens, exactly as a sibling block
  // always did.
  test('a-brand-only-collection-and-a-brand-only-op-keep-working', async () => {
    const env = await environment('demo-merge-brand-only', compiledWith([
      '    match /leaderboards/{id} {',
      '      allow read: if true;',
      '      allow write: if isAdmin();',
      '    }',
      '',
      '    match /users/{uid} {',
      '      allow delete: if isUser(uid);',
      '    }',
    ].join('\n')));

    try {
      const db = await seedUser(env);

      // Brand-only path: through untouched, calling a framework helper
      await assertSucceeds(db.doc('leaderboards/weekly').get());
      await assertFails(db.doc('leaderboards/weekly').set({ hacked: true }));

      // Brand-only op: the framework declares no `delete`, so this grants it
      await assertSucceeds(db.doc(`users/${UID}`).delete());
      // …and the ops the framework DOES declare are untouched by it
      await assertFails(db.doc('users/somebody-else').set({ streak: {} }, { merge: true }));
    } finally {
      await env.cleanup();
    }
  });

  // The line an older brand's rules open with. A `write` that stood alone on this
  // path would give an admin's browser back what the block beside it refuses.
  test('an-admins-write-on-every-document-opens-no-field-the-framework-keeps', async () => {
    const env = await environment('demo-merge-every-doc-admin', compiledWith([
      '    match /{document=**} {',
      '      allow read, write: if isAdmin();',
      '    }',
    ].join('\n')));

    try {
      await seedUser(env);
      const db = await seedAdmin(env);

      await assertFails(db.doc(`users/${UID}`).set({ subscription: { product: { id: 'max' } } }, { merge: true }));
      await assertFails(db.doc(`users/${UID}`).set({ roles: { admin: true } }, { merge: true }));
      await assertSucceeds(db.doc('leaderboards/weekly').set({ top: 1 }));
    } finally {
      await env.cleanup();
    }
  });

  test('a-write-for-whoever-is-signed-in-on-every-document-opens-none', async () => {
    const env = await environment('demo-merge-every-doc-person', compiledWith([
      '    match /{document=**} {',
      '      allow write: if isAuthenticated();',
      '    }',
    ].join('\n')));

    try {
      const db = await seedUser(env);

      await assertFails(db.doc(`users/${UID}`).set({ roles: { admin: true } }, { merge: true }));
      await assertFails(db.doc('users/somebody-else').set({ streak: { days: 1 } }));
      await assertFails(db.doc('leaderboards/weekly').set({ top: 1 }));
    } finally {
      await env.cleanup();
    }
  });
});
