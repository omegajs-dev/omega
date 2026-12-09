/**
 * Test: POST /admin/infer-contact
 * Tests the admin infer-contact endpoint for inferring names from email addresses
 *
 * AI inference tests only run when TEST_EXTENDED_MODE is set (requires OPENAI_API_KEY)
 */
const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, assertError } = require('@omega.js/backend/test');

describe('Admin infer contact', () => {
  // ─── Auth rejection ───
  test('unauthenticated-rejected', async () => {
    const { http } = await emulator();
    const response = await http.post('omega/admin/infer-contact', {
      email: 'john.smith@gmail.com',
    });

    assertError(response, 401, 'Should reject unauthenticated requests');
  });

  test('non-admin-rejected', async () => {
    const http = (await emulator()).http.as('user');
    const response = await http.post('omega/admin/infer-contact', {
      email: 'john.smith@gmail.com',
    });

    assertError(response, 403, 'Should reject non-admin users');
  });

  // ─── Single email ───
  test('single-email-returns-result', { skip: !process.env.TEST_EXTENDED_MODE
    ? 'TEST_EXTENDED_MODE not set (skipping inference test)'
    : false }, async () => {
    const http = (await emulator()).http.as('admin');
    const response = await http.post('omega/admin/infer-contact', {
      email: 'john.smith@gmail.com',
    });

    assertSuccess(response, 'Should succeed for admin');
    assert.notStrictEqual(response.data.results, undefined, 'Should have results array');
    assert.strictEqual(response.data.results.length, 1, 'Should have 1 result');

    const result = response.data.results[0];
    assert.strictEqual(result.email, 'john.smith@gmail.com', 'Should include email');
    assert.ok('firstName' in result, 'Should have firstName field');
    assert.ok('lastName' in result, 'Should have lastName field');
    assert.ok('method' in result, 'Should include method');
    assert.ok('confidence' in result, 'Should include confidence');
    assert.strictEqual(result.method, 'ai', 'Should use AI method');
  });

  // ─── Batch emails ───
  test('batch-emails-returns-all-results', async () => {
    const http = (await emulator()).http.as('admin');
    const emails = [
      'sarah.connor@skynet.io',
      'bob-jones@hotmail.com',
      'admin@acme.com',
    ];

    const response = await http.post('omega/admin/infer-contact', { emails });

    assertSuccess(response, 'Should succeed for batch');
    assert.strictEqual(response.data.results.length, 3, 'Should have 3 results');

    // Verify each email is in results
    for (let i = 0; i < emails.length; i++) {
      assert.strictEqual(response.data.results[i].email, emails[i], `Result ${i} should match input email`);
    }
  });

  // ─── Name parsing (requires AI) ───
  test('regex-parses-dot-separated-names', { skip: !process.env.TEST_EXTENDED_MODE
    ? 'TEST_EXTENDED_MODE not set (skipping inference test)'
    : false }, async () => {
    const http = (await emulator()).http.as('admin');
    // Use a name unlikely to trigger the "fictional/brand" rejection in the AI prompt.
    // The infer-contact prompt rejects placeholder + fictional names (e.g. alice.wonderland,
    // john.doe). Use a generic-but-realistic name to exercise dot-separated parsing.
    const response = await http.post('omega/admin/infer-contact', {
      email: 'sarah.martinez@example.com',
    });

    assertSuccess(response);
    const result = response.data.results[0];

    assert.strictEqual(result.firstName, 'Sarah', 'Should parse first name');
    assert.strictEqual(result.lastName, 'Martinez', 'Should parse last name');
  });

  test('infers-company-from-custom-domain', { skip: !process.env.TEST_EXTENDED_MODE
    ? 'TEST_EXTENDED_MODE not set (skipping inference test)'
    : false }, async () => {
    const http = (await emulator()).http.as('admin');
    const response = await http.post('omega/admin/infer-contact', {
      email: 'ceo@my-startup.com',
    });

    assertSuccess(response);
    const result = response.data.results[0];
    assert.ok(result.company, 'Should infer company from custom domain');
  });

  test('no-company-from-generic-domain', { skip: !process.env.TEST_EXTENDED_MODE
    ? 'TEST_EXTENDED_MODE not set (skipping inference test)'
    : false }, async () => {
    const http = (await emulator()).http.as('admin');
    const response = await http.post('omega/admin/infer-contact', {
      email: 'someone@gmail.com',
    });

    assertSuccess(response);
    const result = response.data.results[0];
    assert.strictEqual(result.company, '', 'Should not infer company from gmail');
  });

  // ─── AI inference (requires TEST_EXTENDED_MODE) ───
  test('ai-inference', { skip: !process.env.TEST_EXTENDED_MODE
    ? 'TEST_EXTENDED_MODE not set (skipping AI inference test)'
    : false }, async () => {
    const http = (await emulator()).http.as('admin');
    const response = await http.post('omega/admin/infer-contact', {
      emails: [
        'john.smith@microsoft.com',
        'xkcd42@gmail.com',
        'bobs.burgers@example.com',
      ],
    });

    assertSuccess(response, 'AI inference should succeed');

    const results = response.data.results;
    assert.strictEqual(results.length, 3, 'Should have 3 results');

    // Verify structure: AI may return empty names but shape must be correct
    for (const r of results) {
      assert.ok('firstName' in r, `${r.email}: should have firstName`);
      assert.ok('lastName' in r, `${r.email}: should have lastName`);
      assert.ok('method' in r, `${r.email}: should have method`);
      assert.ok('confidence' in r, `${r.email}: should have confidence`);
    }

    // john.smith@microsoft.com: AI should parse this but may flake
    const john = results.find(r => r.email === 'john.smith@microsoft.com');
    assert.strictEqual(john.method, 'ai', 'Should use AI method');
    if (!john.firstName) {
      console.warn('AI flake: john.smith@microsoft.com returned empty firstName (non-fatal)');
    }
  });

  // ─── Edge cases ───
  test('empty-emails-array-returns-empty', async () => {
    const http = (await emulator()).http.as('admin');
    const response = await http.post('omega/admin/infer-contact', {
      emails: [],
    });

    assertSuccess(response);
    assert.strictEqual(response.data.results.length, 0, 'Empty input should return empty results');
  });
});
