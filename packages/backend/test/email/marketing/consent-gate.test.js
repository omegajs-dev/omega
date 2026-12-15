/**
 * Consent gate test: verifies Marketing.add()/sync() skip users whose
 * consent.marketing.status is the literal string 'revoked' (and ONLY then).
 *
 * sync()'s gate fires before validation and providers, so a revoked doc returns
 * { blocked: 'consent', email } with zero I/O. sync()'s fetch by uid and add()'s
 * lookup by email read a user of the case's own on the emulator (block on revoked,
 * proceed on no-user, fail open on a lookup that throws). No provider is reached.
 */
const Marketing = require('../../../dist/omega/libraries/email/marketing/index.js');
const assert = require('node:assert/strict');
const { describe, test, applyEnv } = require('@omega.js/backend/test');
const { ownFirestore } = require('../../lib/_own-firestore.js');
const { ownOmega, ownContext } = require('../../lib/_own-omega.js');
const { failLookups } = require('../../lib/_firestore-faults.js');

const { isMarketingRevoked } = Marketing;

const UID = '_test-consent-gate';

// Proceed cases must stop at the testing-mode provider guard: never let an ambient
// TEST_EXTENDED_MODE (or provider API keys) in the shell turn this into a live call.
applyEnv(['TEST_EXTENDED_MODE']);

// ─── isMarketingRevoked(): ONLY the literal 'revoked' blocks ───
const GATE_CASES = [
  { name: 'status revoked', doc: { consent: { marketing: { status: 'revoked' } } }, expected: true },
  { name: 'status granted', doc: { consent: { marketing: { status: 'granted' } } }, expected: false },
  { name: 'status null', doc: { consent: { marketing: { status: null } } }, expected: false },
  { name: 'status missing', doc: { consent: { marketing: {} } }, expected: false },
  { name: 'marketing missing', doc: { consent: {} }, expected: false },
  { name: 'consent missing (legacy user)', doc: { auth: { email: 'legacy@gmail.com' } }, expected: false },
  { name: 'empty doc', doc: {}, expected: false },
  { name: 'null doc (no user)', doc: null, expected: false },
  { name: 'undefined doc', doc: undefined, expected: false },
  { name: 'status REVOKED (case-sensitive literal)', doc: { consent: { marketing: { status: 'REVOKED' } } }, expected: false },
  { name: 'status pending (future enum value)', doc: { consent: { marketing: { status: 'pending' } } }, expected: false },
  { name: 'status true (non-string)', doc: { consent: { marketing: { status: true } } }, expected: false },
];

/**
 * A real ctx on a testing instance, so a case that proceeds stops at the provider guard (no
 * network). `written(level)` is the lines of that level.
 */
function ownRequest(admin) {
  const { ctx, calls } = ownContext(ownOmega({ admin }));

  return { ctx, written: (level) => calls.filter((call) => call.level === level) };
}

/** One over a project of the case's own on the emulator, holding `userDoc` at users/{UID} when there is one. */
async function ctxOver(userDoc) {
  const { admin } = await ownFirestore({ docs: userDoc ? { [`users/${UID}`]: userDoc } : {} });

  return { admin, ...ownRequest(admin) };
}

const REVOKED_DOC = {
  auth: { email: 'revoked.user@gmail.com' },
  consent: { marketing: { status: 'revoked' } },
};

const GRANTED_DOC = {
  auth: { email: 'granted.user@gmail.com' },
  consent: { marketing: { status: 'granted' } },
};

const LEGACY_DOC = {
  auth: { email: 'legacy.user@gmail.com' },
  // No consent field at all: pre-consent-system user, must keep syncing
};

describe('Marketing consent gate (revoked-only skip on add/sync)', () => {
  // ─── 1. isMarketingRevoked() semantics ───
  for (const { name, doc, expected } of GATE_CASES) {
    test(`isMarketingRevoked: ${name}`, () => {
      const actual = isMarketingRevoked(doc);

      assert.strictEqual(actual, expected, `Expected ${expected}, got ${actual}`);
    });
  }

  // ─── 2. sync() blocks a revoked doc (gate fires before validation/providers) ───
  test('sync(): blocks revoked doc', async () => {
    const { ctx, written } = ownRequest();
    const result = await new Marketing(ctx).sync(REVOKED_DOC);

    assert.strictEqual(result.blocked, 'consent', `Expected blocked='consent', got ${JSON.stringify(result)}`);
    assert.strictEqual(result.email, 'revoked.user@gmail.com', `blocked result must include the email, got ${JSON.stringify(result)}`);
    assert.strictEqual(written('warn').length, 1, `revoked skip must log a warn, got ${written('warn').length}`);
  });

  // ─── 3. sync() proceeds on missing consent (legacy user) ───
  test('sync(): proceeds on missing consent', async () => {
    const { ctx } = ownRequest();
    const result = await new Marketing(ctx).sync(LEGACY_DOC);

    assert.strictEqual(result.blocked, undefined, `Expected no block, got ${JSON.stringify(result)}`);
  });

  // ─── 4. sync() proceeds on granted consent ───
  test('sync(): proceeds on granted consent', async () => {
    const { ctx } = ownRequest();
    const result = await new Marketing(ctx).sync(GRANTED_DOC);

    assert.strictEqual(result.blocked, undefined, `Expected no block, got ${JSON.stringify(result)}`);
  });

  // ─── 5. sync() by uid blocks when the fetched doc is revoked ───
  test('sync(uid): blocks revoked fetched doc', async () => {
    const { ctx } = await ctxOver(REVOKED_DOC);
    const result = await new Marketing(ctx).sync(UID);

    assert.strictEqual(result.blocked, 'consent', `Expected the users/{uid} doc to block, got ${JSON.stringify(result)}`);
    assert.strictEqual(result.email, 'revoked.user@gmail.com', 'naming the address that doc holds');
  });

  // ─── 6. add() blocks when the email maps to a revoked user ───
  test('add(): blocks revoked user by email', async () => {
    const { ctx, written } = await ctxOver(REVOKED_DOC);
    const result = await new Marketing(ctx).add({ email: 'revoked.user@gmail.com' });

    assert.strictEqual(result.blocked, 'consent', `Expected blocked='consent', got ${JSON.stringify(result)}`);
    assert.strictEqual(result.email, 'revoked.user@gmail.com', `blocked result must include the email, got ${JSON.stringify(result)}`);
    assert.strictEqual(written('warn').length, 1, `revoked skip must log a warn, got ${written('warn').length}`);
  });

  // ─── 7. add() normalizes the email for the lookup ───
  test('add(): lookup trims + lowercases the email', async () => {
    const { ctx } = await ctxOver(REVOKED_DOC);
    const result = await new Marketing(ctx).add({ email: '  Revoked.User@GMAIL.com  ' });

    assert.strictEqual(result.blocked, 'consent', `The address finds the user stored in lower case, got ${JSON.stringify(result)}`);
  });

  // ─── 8. add() proceeds when no user doc exists (pure newsletter contact) ───
  test('add(): proceeds when no user doc exists', async () => {
    const { ctx } = await ctxOver(null);
    const result = await new Marketing(ctx).add({ email: 'newsletter.reader@gmail.com' });

    assert.strictEqual(result.blocked, undefined, `Expected no block, got ${JSON.stringify(result)}`);
  });

  // ─── 9. add() proceeds when the matched user has no consent field (legacy) ───
  test('add(): proceeds on legacy user (no consent field)', async () => {
    const { ctx } = await ctxOver(LEGACY_DOC);
    const result = await new Marketing(ctx).add({ email: 'legacy.user@gmail.com' });

    assert.strictEqual(result.blocked, undefined, `Expected no block, got ${JSON.stringify(result)}`);
  });

  // ─── 10. add() fails open when the lookup errors ───
  test('add(): fails open on lookup error', async () => {
    const { admin, ctx, written } = await ctxOver(null);
    failLookups(admin, ['someone@gmail.com']);
    const result = await new Marketing(ctx).add({ email: 'someone@gmail.com' });

    assert.strictEqual(result.blocked, undefined, `Expected no block, got ${JSON.stringify(result)}`);
    assert.strictEqual(written('error').length, 1, `lookup error must be logged, got ${written('error').length}`);
  });
});
