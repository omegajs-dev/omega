/**
 * Test: AI schema resolution (libraries/ai/providers/openai.js)
 *
 * Verifies resolveSchema() — loading JSON Schema from inline objects or file paths.
 */
const path = require('path');
const jetpack = require('fs-jetpack');
const OpenAI = require('../../dist/omega/libraries/ai/providers/openai.js');
const assert = require('node:assert/strict');
const { describe, test, after } = require('@omega.js/backend/test');
const { resolveSchema } = OpenAI._internals;

function noopLog() {}

const FIXTURES_DIR = path.join(__dirname, '..', 'fixtures', 'ai-schema');
const VALID_SCHEMA_PATH = path.join(FIXTURES_DIR, 'valid.json');
const INVALID_SCHEMA_PATH = path.join(FIXTURES_DIR, 'invalid.json');
const VALID_SCHEMA = {
  type: 'object',
  properties: {
    name: { type: 'string', description: 'The name' },
    tags: { type: 'array', items: { type: 'string' } },
  },
  required: ['name', 'tags'],
  additionalProperties: false,
};

// The runner has no before/after hooks (module contract: tests[] + cleanup),
// so each test that reads from disk seeds the fixtures itself (idempotent).
function ensureFixtures() {
  jetpack.write(VALID_SCHEMA_PATH, VALID_SCHEMA);
  jetpack.write(INVALID_SCHEMA_PATH, '{ not valid json !!!');
}

describe('AI schema resolution (inline vs file path)', () => {
  after(async () => {
    jetpack.remove(FIXTURES_DIR);
  });

  test('undefined-returns-undefined', async () => {
    assert.strictEqual(resolveSchema(undefined, noopLog), undefined, 'undefined → undefined');
  });

  test('null-returns-undefined', async () => {
    assert.strictEqual(resolveSchema(null, noopLog), undefined, 'null → undefined');
  });

  test('false-returns-undefined', async () => {
    assert.strictEqual(resolveSchema(false, noopLog), undefined, 'false → undefined');
  });

  test('inline-object-returned-as-is', async () => {
    const inline = { type: 'object', properties: { x: { type: 'string' } } };
    const result = resolveSchema(inline, noopLog);
    assert.deepStrictEqual(result, inline, 'inline schema passed through unchanged');
  });

  test('path-loads-json-file', async () => {
    ensureFixtures();
    const result = resolveSchema({ path: VALID_SCHEMA_PATH }, noopLog);
    assert.deepStrictEqual(result, VALID_SCHEMA, 'loaded schema matches fixture');
  });

  test('path-not-found-throws', async () => {
    let threw = false;
    try {
      resolveSchema({ path: '/nonexistent/schema.json' }, noopLog);
    } catch (e) {
      threw = true;
      assert.strictEqual(e.message.includes('not found'), true, 'error mentions not found');
    }
    assert.strictEqual(threw, true, 'should throw on missing file');
  });

  test('path-to-directory-throws', async () => {
    ensureFixtures();
    let threw = false;
    try {
      resolveSchema({ path: FIXTURES_DIR }, noopLog);
    } catch (e) {
      threw = true;
      assert.strictEqual(e.message.includes('is a directory'), true, 'error mentions directory');
    }
    assert.strictEqual(threw, true, 'should throw on directory path');
  });

  test('invalid-json-throws', async () => {
    ensureFixtures();
    let threw = false;
    try {
      resolveSchema({ path: INVALID_SCHEMA_PATH }, noopLog);
    } catch (e) {
      threw = true;
    }
    assert.strictEqual(threw, true, 'should throw on invalid JSON');
  });
});
