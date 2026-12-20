/**
 * Test: libraries/infer-contact.js
 * Unit tests for contact inference from email addresses
 *
 * AI tests only run when TEST_EXTENDED_MODE is set.
 */
const { inferContact } = require('../../dist/omega/libraries/infer-contact.js');
const assert = require('node:assert/strict');
const { describe, test, emulator, ownEnv } = require('@omega.js/backend/test');
const Context = require('../../dist/omega/context.js');
const { ownOmega, ownContext } = require('../lib/_own-omega.js');

describe('Infer contact from email', () => {
  // ─── inferContact: returns empty without AI key ───
  test('infer-contact-no-ai-returns-none', async () => {
    // Without OPENAI_API_KEY, should return empty result
    const result = await inferContact('alice.wonderland@example.com', undefined, { env: ownEnv(['OPENAI_API_KEY']) });

    assert.strictEqual(result.firstName, '', 'No first name without AI');
    assert.strictEqual(result.lastName, '', 'No last name without AI');
    assert.strictEqual(result.company, '', 'No company without AI');
    assert.strictEqual(result.method, 'none', 'Method should be none');
    assert.strictEqual(result.confidence, 0, 'Confidence should be 0');
  });

  // ─── inferContact: the ONE key name ───
  // The bare OPENAI_API_KEY is the only name (no OMEGA_ prefix), and a company-wide value reaches it through the .env cascade's
  // company layer under that same name.
  test('infer-contact-reads-the-bare-openai-key', async () => {
    let handedKey = null;
    const { ctx } = ownContext(ownOmega());

    // The model is a cloud
    ctx.ai.request = async (options) => {
      handedKey = options.apiKey;
      return {
        content: { firstName: 'john', lastName: 'smith', company: 'acme', confidence: 0.9 },
      };
    };

    const result = await inferContact('john.smith@acme.com', ctx, { env: ownEnv({ OPENAI_API_KEY: 'openai-key-fixture' }) });

    assert.strictEqual(handedKey, 'openai-key-fixture', 'OPENAI_API_KEY reaches the AI request');
    assert.strictEqual(result.method, 'ai', 'the AI path ran');
    assert.strictEqual(result.firstName, 'John', 'the inferred name comes back capitalized');
  });

  // ─── inferContact: AI path (requires TEST_EXTENDED_MODE) ───
  test('infer-contact-ai', { skip: !process.env.TEST_EXTENDED_MODE ? 'TEST_EXTENDED_MODE not set (skipping AI inference test)' : false }, async (t) => {
    const { omega } = await emulator();
    if (!process.env.OPENAI_API_KEY) {
      return t.skip('OPENAI_API_KEY not set');
    }

    const ctx = new Context(omega);
    const result = await inferContact('john.smith@microsoft.com', ctx);

    assert.ok(result, 'Should return a result');
    assert.strictEqual(result.method, 'ai', 'Should use AI method');
    assert.ok(Object.hasOwn(result, 'firstName'), 'Should have firstName');
    assert.ok(Object.hasOwn(result, 'lastName'), 'Should have lastName');
    assert.strictEqual(typeof result.confidence, 'number', 'Confidence should be a number');
  });
});
