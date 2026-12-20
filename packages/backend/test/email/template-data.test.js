/**
 * Test: prepare.buildTemplateData(), the data tree an email's template renders from:
 * omega's defaults, the caller's `data` over them, the rendered HTML over both
 *
 * Each case builds one tree from objects of its own.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { buildTemplateData } = require('../../dist/omega/libraries/email/prepare.js');

const BRAND = { id: 'acme', name: 'Acme', url: 'https://acme.test', images: { wordmark: 'https://acme.test/w.png' } };

/** The tree of an Acme email, with what the case names laid over its settings. */
const build = (settings) => buildTemplateData({
  brand: structuredClone(BRAND),
  subject: 'Hello',
  signoff: { type: 'team' },
  categories: ['transactional', 'acme', 'account/welcome'],
  ...settings,
});

describe('Email template data', () => {
  test('a shorter list in the caller data replaces the default list whole', () => {
    const { email } = build({ callerData: { email: { categories: ['mine'] } } });

    assert.deepStrictEqual(email.categories, ['mine']);
    assert.strictEqual(email.subject, 'Hello', 'a key the caller left out keeps its default');
  });

  test('the rendered HTML wins over the caller message, and writes into neither the caller data nor the brand', () => {
    const brand = structuredClone(BRAND);
    const callerData = {
      content: { title: 'Welcome', message: '**raw**' },
      brand: { name: 'Their brand', images: { wordmark: 'https://theirs.test/w.png' } },
    };
    const sent = structuredClone(callerData);

    const data = build({ brand, callerData, contentHtml: '<p><strong>raw</strong></p>' });

    assert.deepStrictEqual(data.content, { title: 'Welcome', message: '<p><strong>raw</strong></p>' });
    assert.strictEqual(data.brand.name, 'Their brand');
    assert.deepStrictEqual(callerData, sent);
    assert.deepStrictEqual(brand, BRAND);
  });
});
