/**
 * `targets.backend.records`: the collections that are an exception, those that belong to nobody,
 * are kept without the person or are left out of the copy of their data. omega's own are the
 * defaults, each with the reason. The contract: docs/shared/config.md.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');

const { validateConfig } = require('../../src/index.js');
const { loadUnderCompany } = require('../lib/_under-company.js');

/** What the validator says of a backend whose `records` holds `essays` alone. */
const errorsOf = (essays) => validateConfig({ brand: { id: 'mini', name: 'MiniCo' }, records: { essays } }, { target: 'backend' }).errors;

/** The `records` a backend loads, the brand and its company each saying what is given here, or nothing. */
const recordsOf = ({ brand, company } = {}) => loadUnderCompany({
  backend: brand && { records: brand },
  company: company && { targets: { backend: { records: company } } },
}, 'backend').records;

describe('records', () => {
  test('records: a collection with its reason passes, one with none is refused by name', () => {
    assert.deepStrictEqual(errorsOf({ owner: false, reason: 'The essays every visitor reads' }), []);
    assert.deepStrictEqual(errorsOf({ owner: false }), ['config.records.essays needs a reason: one sentence that says why']);
  });

  test('records: a key nobody knows is refused by name', () => {
    const errors = errorsOf({ owner: false, reason: 'The essays every visitor reads', shared: true });

    assert.strictEqual(errors.length, 1, errors.join('\n'));
    assert.ok(errors[0].includes('config.records.essays.shared'), errors[0]);
  });

  test('records: a collection that is kept, with what is taken out, and one left out of the copy pass with their reason', () => {
    assert.deepStrictEqual(errorsOf({ keep: true, remove: ['address', 'contact.phone'], reason: 'The seller still needs the order' }), []);
    assert.deepStrictEqual(errorsOf({ download: false, reason: 'It would show how spam is found' }), []);
  });

  for (const [what, essays, named] of [
    ['`remove` in a collection that is not kept', { remove: ['address'], reason: 'The seller still needs it' }, 'remove'],
    ['`remove` that is no list', { keep: true, remove: 'address', reason: 'The seller still needs it' }, 'remove'],
    ['`download: true`', { download: true, reason: 'It is in the copy anyway' }, 'download'],
    ['a kept collection with no reason', { keep: true }, 'reason'],
    ['one left out of the copy with no reason', { download: false }, 'reason'],
  ]) {
    test(`records: ${what} is refused by name`, () => {
      const errors = errorsOf(essays);

      assert.strictEqual(errors.length, 1, errors.join('\n'));
      assert.ok(errors[0].startsWith('config.records.essays') && errors[0].includes(named), errors[0]);
    });
  }

  test('records: a brand turns omega\'s own rule for its orders off with two keys, and every other rule stays', () => {
    const records = recordsOf({ brand: { 'payments-orders': { keep: false, reason: 'The books are kept elsewhere' } } });

    assert.deepStrictEqual([records['payments-orders'].keep, records['payments-intents'].keep], [false, true]);
    assert.strictEqual(records['payments-orders'].reason, 'The books are kept elsewhere');
  });

  test('records: a brand that says nothing has omega\'s own collections, and one that names a collection has it beside them', () => {
    const ofOmega = ['marketing-campaigns', 'content-sources', 'verts', 'brands', 'meta'];
    const nobodys = (records) => ofOmega.filter((name) => records[name].owner === false && records[name].reason);

    assert.deepStrictEqual(nobodys(recordsOf({ brand: {} })), ofOmega);

    const records = recordsOf({ brand: { feeds: { owner: false, reason: 'The feeds the brand reads' } } });
    assert.deepStrictEqual(nobodys(records), ofOmega);
    assert.deepStrictEqual(records.feeds, { owner: false, reason: 'The feeds the brand reads' });
  });

  test('records: a brand\'s own word on a collection wins over its company\'s, key by key', () => {
    const { feeds, drafts } = recordsOf({
      company: { feeds: { owner: false, reason: 'What the company says' }, drafts: { owner: false, reason: 'Nobody signs a draft' } },
      brand: { feeds: { reason: 'What the brand says' } },
    });

    assert.deepStrictEqual(feeds, { owner: false, reason: 'What the brand says' });
    assert.deepStrictEqual(drafts, { owner: false, reason: 'Nobody signs a draft' });
  });
});
