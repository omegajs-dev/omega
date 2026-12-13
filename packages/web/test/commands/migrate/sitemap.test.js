/**
 * `omega migrate`: a legacy page's sitemap opt-out becomes `meta.index: false`.
 *
 * "Indexable but out of the sitemap" is not a concept: one `meta.index`
 * decides the robots tag, the sitemap, pages.json and llms.txt alike. A legacy
 * page that opted out of the sitemap meant "keep this page out of the machine
 * files", so the codemod writes the flag that still says so, instead of leaving
 * the engine to strip the key and drop the page's intent.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/web/test');
const yaml = require('js-yaml');
const { applyRules } = require('../../../dist/migrate/codemod.js');

/** The frontmatter of a converted page, parsed (a duplicate key throws). */
function frontmatterOf(text) {
  const match = text.match(/^---\n([\s\S]*?)\n---\n/);
  if (!match) throw new Error(`no frontmatter fence in:\n${text}`);

  return yaml.load(match[1]);
}

const BODY = ['<h1>Thanks for subscribing</h1>', ''];

describe('migrate-sitemap', () => {
  test('rules: `sitemap: false` becomes `meta.index: false`, and no sitemap key survives', () => {
    const input = ['---', 'layout: frontend/core/base', 'permalink: /thanks', 'sitemap: false', '---', ...BODY].join('\n');

    const { text } = applyRules(input, 'thanks.html');
    const front = frontmatterOf(text);

    assert.strictEqual(front.meta && front.meta.index, false, `the page is kept out of every machine file: ${text}`);
    assert.strictEqual('sitemap' in front, false, 'the retired key is gone');
    assert.strictEqual(front.permalink, '/thanks', 'the rest of the frontmatter is untouched');
    assert.strictEqual(text.endsWith(BODY.join('\n')), true, 'and so is the body');
  });

  test('rules: `sitemap.include: false` joins the page\'s own meta block as `index: false`', () => {
    const input = [
      '---',
      'layout: frontend/core/base',
      'permalink: /thanks',
      'meta:',
      '  title: "Thanks"',
      'sitemap:',
      '  include: false',
      '---',
      ...BODY,
    ].join('\n');

    const { text } = applyRules(input, 'thanks.html');
    const front = frontmatterOf(text);

    assert.deepStrictEqual(front.meta, { title: 'Thanks', index: false }, `one meta block, carrying both keys: ${text}`);
    assert.strictEqual('sitemap' in front, false, 'the retired key is gone');
  });
});
