/**
 * Test: GET /payments/discount
 * Tests discount code validation endpoint
 */

const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, assertError } = require('@omega.js/backend/test');
describe('Discount code validation', () => {
  test('rejects-missing-code', async () => {
    const { http } = await emulator();
    const response = await http.as('none').get('omega/payments/discount');

    assertError(response, 400, 'Should reject missing code');
  });

  test('returns-valid-for-known-code', async () => {
    const { http } = await emulator();
    const response = await http.as('none').get('omega/payments/discount', {
      code: 'FLASH20',
    });

    assertSuccess(response, 'Should succeed for valid code');
    assert.strictEqual(response.data.valid, true, 'Should be valid');
    assert.strictEqual(response.data.code, 'FLASH20', 'Should return normalized code');
    assert.strictEqual(response.data.percent, 20, 'Should return correct percent');
    assert.strictEqual(response.data.duration, 'once', 'Should return duration');
  });

  test('returns-what-a-flat-code-takes-off', async () => {
    const { http } = await emulator();
    const response = await http.as('none').get('omega/payments/discount', {
      code: 'WELCOME10OFF',
    });

    assertSuccess(response, 'Should succeed for a flat code');
    assert.deepStrictEqual(response.data, { valid: true, code: 'WELCOME10OFF', unitAmount: 1000, duration: 'once' });
  });

  test('returns-valid-case-insensitive', async () => {
    const { http } = await emulator();
    const response = await http.as('none').get('omega/payments/discount', {
      code: 'flash20',
    });

    assertSuccess(response, 'Should succeed for lowercase code');
    assert.strictEqual(response.data.valid, true, 'Should be valid (case-insensitive)');
    assert.strictEqual(response.data.code, 'FLASH20', 'Should return uppercase code');
  });

  test('returns-invalid-for-unknown-code', async () => {
    const { http } = await emulator();
    const response = await http.as('none').get('omega/payments/discount', {
      code: 'NOTAREALCODE',
    });

    assertSuccess(response, 'Should return 200 even for invalid code');
    assert.strictEqual(response.data.valid, false, 'Should be invalid');
  });

  test('validates-all-known-codes', async () => {
    const { http } = await emulator();
    const codes = [
      { code: 'FLASH20', percent: 20 },
      { code: 'SAVE10', percent: 10 },
      { code: 'WELCOME15', percent: 15 },
    ];

    for (const { code, percent } of codes) {
      const response = await http.as('none').get('omega/payments/discount', { code });

      assertSuccess(response, `Should succeed for ${code}`);
      assert.strictEqual(response.data.valid, true, `${code} should be valid`);
      assert.strictEqual(response.data.percent, percent, `${code} should be ${percent}%`);
      assert.strictEqual(response.data.duration, 'once', `${code} should be once`);
    }
  });
});
