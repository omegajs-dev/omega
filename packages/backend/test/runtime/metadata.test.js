/**
 * Test: services/metadata.js — the document metadata stamp
 *
 * Every framework write stamps `metadata.updated` (ISO + UNIX) and a `tag`
 * through this one helper. The contracts that matter downstream:
 *   - `updated` is REFRESHED on every set, `created` is never touched (a
 *     re-stamp must not rewrite a document's birth time).
 *   - `tag` is caller-supplied when given, otherwise a fresh uuid — it is the
 *     idempotency handle events dedupe on.
 *   - timestamp and timestampUNIX describe the SAME instant.
 */
const Metadata = require('../../dist/omega/services/metadata.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { ownOmega, ownContext } = require('../lib/_own-omega.js');

const { ctx } = ownContext(ownOmega());

describe('Metadata.set() document stamping', () => {
  // ─── Shape ───
  test('stamps-updated-and-tag-on-a-bare-document', async () => {
    const doc = {};
    const metadata = new Metadata(ctx).set({}, doc);

    assert.strictEqual(typeof metadata.updated.timestamp, 'string');
    assert.strictEqual(typeof metadata.updated.timestampUNIX, 'number');
    assert.strictEqual(typeof metadata.tag, 'string');
    assert.strictEqual(doc.metadata, metadata, 'the stamp is written onto the document');
  });

  test('timestamp-and-timestampUNIX-describe-the-same-instant', async () => {
    const metadata = new Metadata(ctx).set({}, {});
    const iso = metadata.updated.timestamp;

    assert.strictEqual(iso.endsWith('Z'), true, 'ISO-8601 in UTC');
    assert.strictEqual(Math.floor(new Date(iso).getTime() / 1000), metadata.updated.timestampUNIX);
  });

  // ─── The tag ───
  test('a-supplied-tag-is-used-verbatim', async () => {
    const metadata = new Metadata(ctx).set({ tag: 'evt_abc123' }, {});

    assert.strictEqual(metadata.tag, 'evt_abc123');
  });

  test('an-absent-tag-becomes-a-fresh-uuid-every-time', async () => {
    const first = new Metadata(ctx).set({}, {});
    const second = new Metadata(ctx).set({}, {});

    assert.strictEqual(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(first.tag), true);
    assert.strictEqual(first.tag === second.tag, false, 'two stamps never share a tag');
  });

  // ─── Preservation: the birth time must survive a re-stamp ───
  test('re-stamping-refreshes-updated-and-preserves-created', async () => {
    const doc = {
      name: 'keep me',
      metadata: {
        created: { timestamp: '2020-01-01T00:00:00.000Z', timestampUNIX: 1577836800 },
        updated: { timestamp: '2020-01-01T00:00:00.000Z', timestampUNIX: 1577836800 },
        tag: 'old-tag',
      },
    };

    const metadata = new Metadata(ctx).set({ tag: 'new-tag' }, doc);

    assert.deepStrictEqual(metadata.created, { timestamp: '2020-01-01T00:00:00.000Z', timestampUNIX: 1577836800 });
    assert.strictEqual(metadata.updated.timestamp === '2020-01-01T00:00:00.000Z', false, 'updated moved');
    assert.strictEqual(metadata.updated.timestampUNIX > 1577836800, true);
    assert.strictEqual(metadata.tag, 'new-tag');
    assert.strictEqual(doc.name, 'keep me', 'non-metadata fields are untouched');
  });

  test('a-document-with-partial-metadata-is-filled-in', async () => {
    const doc = { metadata: { created: { timestamp: '2020-01-01T00:00:00.000Z' } } };

    const metadata = new Metadata(ctx).set({}, doc);

    assert.strictEqual(metadata.created.timestamp, '2020-01-01T00:00:00.000Z');
    assert.strictEqual(typeof metadata.updated.timestampUNIX, 'number');
  });

  // ─── No document at all ───
  test('an-absent-document-stamps-onto-a-fresh-one', async () => {
    const metadata = new Metadata(ctx).set({});

    assert.strictEqual(typeof metadata.updated.timestamp, 'string');
    assert.strictEqual(typeof metadata.tag, 'string');
  });
});
