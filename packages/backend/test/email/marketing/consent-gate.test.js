/**
 * Consent gate test: verifies Marketing.add()/sync() skip users whose
 * consent.marketing.status is the literal string 'revoked' (and ONLY then).
 *
 * Plain-node (no emulator, no providers, no network): sync()'s gate fires before
 * validation and providers, so a revoked doc returns { blocked: 'consent', email }
 * with zero I/O; add()'s by-email lookup runs on an in-memory firestore stand-in
 * (block on revoked, proceed on no-user, fail open on lookup error). The emulator
 * suites under test/routes/marketing/ cover the real Firestore paths.
 */
const Marketing = require('../../../dist/omega/libraries/email/marketing/index.js');
const assert = require('node:assert/strict');
const { describe, test, applyEnv } = require('@omega.js/backend/test');

const { isMarketingRevoked } = Marketing;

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
 * Minimal ctx: just what the Marketing constructor + gate paths read.
 * isTesting() → true so proceed cases stop at the provider guard (no network).
 */
function buildAssistant(admin) {
  const calls = { logs: [], warns: [], errors: [] };

  const ctx = {
    omega: {
      firebase: { admin },
      config: {},
    },
    isTesting: () => true,
    log: (...args) => calls.logs.push(args),
    warn: (...args) => calls.warns.push(args),
    error: (...args) => calls.errors.push(args),
    debug: () => {},
  };

  return { ctx, calls };
}

/**
 * Minimal in-memory firestore stand-in for add()'s by-email lookup and sync()'s
 * by-uid fetch. `userDoc: null` → empty query result / nonexistent doc.
 * `failLookup: true` → the query get() rejects (exercises the fail-open path).
 */
function buildAdmin({ userDoc = null, failLookup = false } = {}) {
  const captured = { queries: [], docPaths: [] };

  const admin = {
    firestore: () => ({
      collection: (name) => ({
        where: (field, op, value) => {
          captured.queries.push({ collection: name, field, op, value });
          return {
            limit: () => ({
              get: async () => {
                if (failLookup) {
                  throw new Error('firestore unavailable');
                }
                return userDoc
                  ? { empty: false, docs: [{ id: 'test-uid', data: () => userDoc }] }
                  : { empty: true, docs: [] };
              },
            }),
          };
        },
      }),
      doc: (path) => {
        captured.docPaths.push(path);
        return {
          get: async () => ({
            exists: !!userDoc,
            data: () => userDoc,
          }),
        };
      },
    }),
  };

  return { admin, captured };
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
    const { ctx, calls } = buildAssistant(null);
    const result = await new Marketing(ctx).sync(REVOKED_DOC);

    assert.strictEqual(result.blocked, 'consent', `Expected blocked='consent', got ${JSON.stringify(result)}`);
    assert.strictEqual(result.email, 'revoked.user@gmail.com', `blocked result must include the email, got ${JSON.stringify(result)}`);
    assert.strictEqual(calls.warns.length, 1, `revoked skip must log a warn, got ${calls.warns.length}`);
  });

  // ─── 3. sync() proceeds on missing consent (legacy user) ───
  test('sync(): proceeds on missing consent', async () => {
    const { ctx } = buildAssistant(null);
    const result = await new Marketing(ctx).sync(LEGACY_DOC);

    assert.strictEqual(result.blocked, undefined, `Expected no block, got ${JSON.stringify(result)}`);
  });

  // ─── 4. sync() proceeds on granted consent ───
  test('sync(): proceeds on granted consent', async () => {
    const { ctx } = buildAssistant(null);
    const result = await new Marketing(ctx).sync(GRANTED_DOC);

    assert.strictEqual(result.blocked, undefined, `Expected no block, got ${JSON.stringify(result)}`);
  });

  // ─── 5. sync() by uid blocks when the fetched doc is revoked ───
  test('sync(uid): blocks revoked fetched doc', async () => {
    const { admin, captured } = buildAdmin({ userDoc: REVOKED_DOC });
    const { ctx } = buildAssistant(admin);
    const result = await new Marketing(ctx).sync('revoked-uid');

    assert.strictEqual(result.blocked, 'consent', `Expected blocked='consent', got ${JSON.stringify(result)}`);
    assert.strictEqual(captured.docPaths[0], 'users/revoked-uid', `Expected a users/{uid} fetch, got ${JSON.stringify(captured.docPaths)}`);
  });

  // ─── 6. add() blocks when the email maps to a revoked user ───
  test('add(): blocks revoked user by email', async () => {
    const { admin, captured } = buildAdmin({ userDoc: REVOKED_DOC });
    const { ctx, calls } = buildAssistant(admin);
    const result = await new Marketing(ctx).add({ email: 'revoked.user@gmail.com' });

    assert.strictEqual(result.blocked, 'consent', `Expected blocked='consent', got ${JSON.stringify(result)}`);
    assert.strictEqual(result.email, 'revoked.user@gmail.com', `blocked result must include the email, got ${JSON.stringify(result)}`);
    assert.strictEqual(calls.warns.length, 1, `revoked skip must log a warn, got ${calls.warns.length}`);

    const query = captured.queries[0];

    assert.ok(query
        && query.collection === 'users'
        && query.field === 'auth.email'
        && query.op === '=='
        && query.value === 'revoked.user@gmail.com', `add() must look up users by auth.email (the webhook-provider query), got ${JSON.stringify(query)}`);
  });

  // ─── 7. add() normalizes the email for the lookup ───
  test('add(): lookup trims + lowercases the email', async () => {
    const { admin, captured } = buildAdmin({ userDoc: null });
    const { ctx } = buildAssistant(admin);
    await new Marketing(ctx).add({ email: '  Revoked.User@GMAIL.com  ' });

    assert.strictEqual(captured.queries[0]?.value, 'revoked.user@gmail.com', `Got ${JSON.stringify(captured.queries[0])}`);
  });

  // ─── 8. add() proceeds when no user doc exists (pure newsletter contact) ───
  test('add(): proceeds when no user doc exists', async () => {
    const { admin } = buildAdmin({ userDoc: null });
    const { ctx } = buildAssistant(admin);
    const result = await new Marketing(ctx).add({ email: 'newsletter.reader@gmail.com' });

    assert.strictEqual(result.blocked, undefined, `Expected no block, got ${JSON.stringify(result)}`);
  });

  // ─── 9. add() proceeds when the matched user has no consent field (legacy) ───
  test('add(): proceeds on legacy user (no consent field)', async () => {
    const { admin } = buildAdmin({ userDoc: LEGACY_DOC });
    const { ctx } = buildAssistant(admin);
    const result = await new Marketing(ctx).add({ email: 'legacy.user@gmail.com' });

    assert.strictEqual(result.blocked, undefined, `Expected no block, got ${JSON.stringify(result)}`);
  });

  // ─── 10. add() fails open when the lookup errors ───
  test('add(): fails open on lookup error', async () => {
    const { admin } = buildAdmin({ failLookup: true });
    const { ctx, calls } = buildAssistant(admin);
    const result = await new Marketing(ctx).add({ email: 'someone@gmail.com' });

    assert.strictEqual(result.blocked, undefined, `Expected no block, got ${JSON.stringify(result)}`);
    assert.strictEqual(calls.errors.length, 1, `lookup error must be logged, got ${calls.errors.length}`);
  });
});
