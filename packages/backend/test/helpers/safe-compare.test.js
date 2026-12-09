/**
 * Test: helpers/safe-compare.js — constant-time secret comparison
 *
 * safeCompare is the ONE door every secret check goes through (admin keys,
 * webhook keys). Two contracts:
 *   - Correctness: true ONLY for two identical non-empty strings. Anything
 *     absent, empty, or non-string is false — a missing env var must never
 *     compare equal to a missing header.
 *   - Constant time: both sides are reduced to a fixed-length SHA-256 digest
 *     before crypto.timingSafeEqual, so DIFFERENT-LENGTH inputs must compare
 *     without throwing (timingSafeEqual itself rejects unequal buffers).
 */
const safeCompare = require('../../dist/omega/helpers/safe-compare.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

describe('safeCompare() constant-time secret comparison', () => {
  // ─── Equality ───
  test('identical-strings-match', async () => {
    assert.strictEqual(safeCompare('sk_live_abc123', 'sk_live_abc123'), true);
    assert.strictEqual(safeCompare('a', 'a'), true);
  });

  test('different-strings-do-not-match', async () => {
    assert.strictEqual(safeCompare('sk_live_abc123', 'sk_live_abc124'), false);
    assert.strictEqual(safeCompare('a', 'b'), false);
  });

  test('comparison-is-case-and-whitespace-sensitive', async () => {
    assert.strictEqual(safeCompare('Secret', 'secret'), false);
    assert.strictEqual(safeCompare('secret ', 'secret'), false);
    assert.strictEqual(safeCompare('\nsecret', 'secret'), false);
  });

  // ─── The length hazard: the digest is what makes this safe ───
  test('different-lengths-return-false-without-throwing', async () => {
    // A raw timingSafeEqual on these buffers would throw.
    assert.strictEqual(safeCompare('short', 'a-much-longer-secret-value'), false);
    assert.strictEqual(safeCompare('a-much-longer-secret-value', 'short'), false);
    assert.strictEqual(safeCompare('prefix', 'prefix-and-more'), false);
  });

  test('a-matching-prefix-is-still-false', async () => {
    assert.strictEqual(safeCompare('sk_live_', 'sk_live_abc123'), false);
    assert.strictEqual(safeCompare('sk_live_abc123', 'sk_live_'), false);
  });

  // ─── Absent / empty / wrong-type: the missing-env-var hazard ───
  test('empty-strings-never-match-even-each-other', async () => {
    assert.strictEqual(safeCompare('', ''), false);
    assert.strictEqual(safeCompare('', 'secret'), false);
    assert.strictEqual(safeCompare('secret', ''), false);
  });

  test('undefined-and-null-never-match', async () => {
    assert.strictEqual(safeCompare(undefined, undefined), false);
    assert.strictEqual(safeCompare(null, null), false);
    assert.strictEqual(safeCompare(undefined, 'secret'), false);
    assert.strictEqual(safeCompare('secret', undefined), false);
    assert.strictEqual(safeCompare(null, 'secret'), false);
  });

  test('non-string-inputs-never-match', async () => {
    assert.strictEqual(safeCompare(123, 123), false);
    assert.strictEqual(safeCompare('123', 123), false);
    assert.strictEqual(safeCompare(true, true), false);
    assert.strictEqual(safeCompare({}, {}), false);
    assert.strictEqual(safeCompare(['a'], ['a']), false);
    assert.strictEqual(safeCompare(Buffer.from('secret'), 'secret'), false);
  });

  // ─── Unicode: the digest works on bytes, not code units ───
  test('unicode-secrets-compare-correctly', async () => {
    assert.strictEqual(safeCompare('sécret-🔑', 'sécret-🔑'), true);
    assert.strictEqual(safeCompare('sécret-🔑', 'secret-🔑'), false);
  });
});
