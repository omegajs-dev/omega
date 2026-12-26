/**
 * The account page as a screen reader meets it, over the page a production build
 * writes. Axe, the checker that comes with Lighthouse (`omega audit`), reads it with
 * each section open in turn, as its menu opens it. Axe leaves out what is not on screen,
 * so the names of the fields in a closed tab or a hidden row are looked at beside it.
 */
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/web/test');

const { builtPage } = require('../../lib/built-page.js');

const AXE = require.resolve('axe-core', { paths: [path.dirname(require.resolve('lighthouse'))] });

/** Runs in the page: what axe calls critical, and a page with no h1, by the section that is open. */
async function findings() {
  const found = [];
  const $sections = [...document.querySelectorAll('.account-section')];
  for (const $open of $sections) {
    $sections.forEach(($section) => $section.classList.toggle('d-none', $section !== $open));
    const { violations } = await window.axe.run();
    violations
      .filter(({ id, impact }) => impact === 'critical' || id === 'page-has-heading-one')
      .forEach(({ id, nodes }) => nodes.forEach(({ target }) => found.push(`${$open.id}: ${id} at ${target}`)));
  }
  return found;
}

/** Runs in the page: each field of the account's sections that says nothing of what it is. */
function unnamedFields() {
  return [...document.querySelectorAll('.account-section :is(input:not([type="hidden"]), select, textarea)')]
    .filter(($field) => $field.labels.length === 0 && !$field.ariaLabel)
    .map(($field) => $field.id);
}

describe('account-accessibility', () => {
  test('axe finds nothing critical on it, whichever section is open, and every field has a name', async () => {
    const { page } = await builtPage('/dashboard/account');
    await page.addScriptTag({ path: AXE });

    assert.deepStrictEqual(await page.evaluate(findings), []);
    assert.deepStrictEqual(await page.evaluate(unnamedFields), []);
  });
});
