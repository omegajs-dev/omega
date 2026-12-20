/**
 * The migrations' shared parts as functions: the delete sentinel, the schema
 * validator, the trim, the metadata timestamps (the one case that names a
 * document's server times, which no emulator lets a test set), and the fold of
 * the legacy attribution blob.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');
const { stamp } = require('@omega.js/account/stamp');

const { FieldValue } = require('../../../src/services/migrations/lib/migration-runner.js');
const { validateDocument } = require('../../../src/services/migrations/lib/schema-validator.js');
const { createSanitizeFix } = require('../../../src/services/migrations/lib/sanitize-strings.js');
const { createMetadataFix } = require('../../../src/services/migrations/lib/ensure-metadata.js');
const { createAttributionFoldFix } = require('../../../src/services/migrations/lib/attribution-touch.js');
const { legacyAttribution, foldedTouch } = require('../../lib/migrations-fixtures.js');

describe('migration-fixes', () => {
  test('migrations: FieldValue.delete() is a stable identity sentinel', () => {
    assert.strictEqual(FieldValue.delete(), FieldValue.delete());
  });

  test('schema-validator: type, required, nullable, and array item checks with dotted paths', () => {
    const schema = {
      token: { type: 'string', required: true },
      owner: { type: 'string', required: true, nullable: true },
      tags: { type: 'array', required: true, itemType: 'string' },
      metadata: {
        type: 'object',
        required: true,
        properties: { created: { type: 'object', required: true } },
      },
    };

    assert.deepStrictEqual(validateDocument({ token: 't', owner: null, tags: ['a'], metadata: { created: {} } }, schema), { valid: true, errors: [] });

    const result = validateDocument({ token: null, tags: ['a', 7], metadata: {} }, schema);
    assert.strictEqual(result.valid, false);
    assert.deepStrictEqual(result.errors.map((e) => [e.field, e.message]), [
      ['token', 'Expected string, got null (field is not nullable)'],
      ['owner', 'Missing required field'],
      ['tags[1]', 'Array item expected string, got number'],
      ['metadata.created', 'Missing required field'],
    ]);
  });

  test('sanitize fix: trims nested strings and array items, no-ops on clean docs', () => {
    const fix = createSanitizeFix();

    assert.strictEqual(fix({ name: 'clean', nested: { ok: 'yes' }, tags: ['a'] }), null);

    const updates = fix({ name: '  padded  ', nested: { ok: 'yes', bad: 'x ' }, tags: [' t1', 't2'] });
    const logs = updates.__logs__;
    delete updates.__logs__;
    assert.deepStrictEqual(updates, { name: 'padded', 'nested.bad': 'x', tags: ['t1', 't2'] });
    assert.strictEqual(logs.length, 3);
  });

  test('metadata fix: moves legacy fields, falls back to server times, no-ops when converged', () => {
    const fix = createMetadataFix({ legacyCreatedFields: ['created'], legacyUpdatedFields: ['updated'] });
    const doc = { id: 'd1', createTime: '2023-01-15T12:00:00.500000Z', updateTime: '2023-02-01T00:00:00.000000Z' };

    // Legacy fields move into metadata.* and are deleted
    const created = stamp('2022-01-01T00:00:00.000Z');
    const updated = stamp('2022-06-01T00:00:00.000Z');
    assert.deepStrictEqual(fix({ created, updated }, doc), {
      'metadata.created': created,
      created: FieldValue.delete(),
      'metadata.updated': updated,
      updated: FieldValue.delete(),
    });

    // No legacy, no metadata → server timestamps, each its whole second
    assert.deepStrictEqual(fix({}, doc), {
      'metadata.created': { timestamp: '2023-01-15T12:00:00.000Z', timestampUNIX: 1673784000 },
      'metadata.updated': { timestamp: '2023-02-01T00:00:00.000Z', timestampUNIX: 1675209600 },
    });

    // Already converged → no-op
    assert.strictEqual(fix({ metadata: { created, updated } }, doc), null);
  });

  test('attribution fold: the legacy utm blob becomes both touches, with no husks, and utm is dropped', () => {
    const fix = createAttributionFoldFix();

    assert.deepStrictEqual(fix({ attribution: legacyAttribution() }), {
      'attribution.first': foldedTouch(),
      'attribution.last': foldedTouch(),
      'attribution.utm': FieldValue.delete(),
    });

    // An untagged blob folds to a touch with no `tags` key at all, never `{}`
    const untagged = fix({ attribution: { utm: { tags: {}, timestamp: null, url: null, page: null } } });
    assert.deepStrictEqual(untagged['attribution.first'], {
      referrer: null, url: null, page: null, timestamp: null,
    });

    // The two touches are separate objects, not one shared reference
    const updates = fix({ attribution: legacyAttribution() });
    assert.notStrictEqual(updates['attribution.first'], updates['attribution.last']);
  });

  test('attribution fold: rebuilt, absent, and half-migrated docs are never re-folded', () => {
    const fix = createAttributionFoldFix();

    // A doc already carrying first/last touch → strict no-op
    assert.strictEqual(fix({ attribution: { affiliate: {}, first: foldedTouch(), last: foldedTouch() } }), null);

    // No attribution at all, or no legacy blob → no-op (nothing is synthesized)
    assert.strictEqual(fix({}), null);
    assert.strictEqual(fix({ attribution: {} }), null);
    assert.strictEqual(fix({ attribution: { affiliate: { code: 'AFF1234' } } }), null);

    // A doc carrying BOTH shapes keeps its touches: only the leftover blob goes
    assert.deepStrictEqual(fix({ attribution: { first: foldedTouch(), last: foldedTouch(), utm: { tags: { utm_source: 'stale' } } } }), {
      'attribution.utm': FieldValue.delete(),
    });
  });
});
