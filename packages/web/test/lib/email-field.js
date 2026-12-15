/**
 * The check for an email field whose label is not shown: `aria-label` alone
 * names it, read off the built page.
 */
const assert = require('node:assert/strict');
const cheerio = require('cheerio');

/**
 * Assert that one form's email input is named by `aria-label`, with no label pointing at it.
 * @param {string} html - the built page
 * @param {string} form - the selector of the form holding the input
 */
function assertEmailNamedByAria(html, form) {
  const $ = cheerio.load(html);
  const input = $(form).find('input[type="email"]');
  assert.strictEqual(input.length, 1, `${form} holds one email input`);
  assert.strictEqual(input.attr('aria-label'), 'Email address', `${form}'s email input names itself`);

  const id = input.attr('id');
  const labels = $('label').filter((_, label) => (id !== undefined && $(label).attr('for') === id) || $(label).find(input).length > 0);
  assert.strictEqual(labels.length, 0, `no label points at ${form}'s email input`);
}

module.exports = { assertEmailNamedByAria };
