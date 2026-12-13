/**
 * `omega migrate` and the retired Jekyll filters: the `compatFilters` codemod
 * rewrites `| <old>` to its omega_* successor, the liquid-lint names a leftover
 * as an error, and a consumer build that still calls one fails naming the fix.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, mkTmp } = require('@omega.js/web/test');
const { applyRules } = require('../../../dist/migrate/codemod.js');
const { lintText } = require('../../../dist/migrate/lint.js');
const { setEnvironment } = require('../../../dist/vendor/config/environment.js');
const { configureOmega } = require('../../../dist/index.js');

const MINI = path.join(__dirname, '..', '..', 'fixtures', 'mini-site');

// Every message down a wrapped error: Eleventy wraps the render error it caught.
function errorText(error) {
  const seen = new Set();
  const messages = [];
  for (let each = error; each && !seen.has(each); each = each.originalError || each.cause) {
    seen.add(each);
    messages.push(String(each.message));
  }
  return messages.join('\n');
}

describe('migrate-compat-filters', () => {
  test('compatFilters rewrites a Jekyll filter to its omega_* name in one edit, and a rerun makes none', () => {
    const first = applyRules('{{ page.date | date_to_xmlschema }}', 'unit.html');
    assert.strictEqual(first.text, '{{ page.date | omega_date_xmlschema }}');
    assert.strictEqual(first.edits.length, 1, `one edit: ${JSON.stringify(first.edits)}`);
    assert.strictEqual(first.edits[0].rule, 'compat-filters', 'reported under its rule');

    const again = applyRules(first.text, 'unit.html');
    assert.strictEqual(again.text, first.text);
    assert.strictEqual(again.edits.length, 0, 'the rewrite is a fixed point');
  });

  test('compatFilters rewrites only a Liquid call, never a markdown table cell or a shell pipe', () => {
    const input = [
      '| Filter | Does |',
      '| --- | --- |',
      '| jsonify | encode |',
      '',
      '```sh',
      'cat a | strip_html',
      '```',
      '',
      '{{ x | jsonify }}',
    ].join('\n');
    const { text, edits } = applyRules(input, 'src/pages/filters.md');
    assert.strictEqual(text, input.replace('{{ x | jsonify }}', '{{ x | omega_jsonify }}'));
    assert.strictEqual(edits.filter((edit) => edit.rule === 'compat-filters').length, 1, `one edit, the Liquid call: ${JSON.stringify(edits)}`);
  });

  test('the lint names a leftover Jekyll filter as an error with its replacement', () => {
    const findings = lintText('{% assign drafts = site.posts | where_exp: "post", "post.draft" %}', 'lint.html');
    const leftovers = findings.filter((finding) => finding.check === 'jekyll-filter');
    assert.strictEqual(leftovers.length, 1, `one jekyll-filter finding: ${JSON.stringify(findings)}`);
    assert.strictEqual(leftovers[0].severity, 'error');
    assert.strictEqual(leftovers[0].message, 'where_exp is a Jekyll filter: use omega_where');

    const migrated = lintText('{% assign drafts = site.posts | omega_where: "post", "post.draft" %}', 'lint.html');
    assert.deepStrictEqual(migrated, [], 'the successor is a known filter');
  });

  test('a consumer build whose page still calls `| slugify` fails naming omega_slugify and the migrate fix', async () => {
    const consumerDir = mkTmp('omega-compat-filters-');
    const out = mkTmp('omega-compat-filters-out-');
    fs.mkdirSync(path.join(consumerDir, 'pages'), { recursive: true });
    fs.writeFileSync(path.join(consumerDir, 'pages', 'legacy-slug.html'), [
      '---',
      'permalink: /legacy-slug',
      '---',
      '<p>{{ "Ian\'s Title" | slugify }}</p>',
    ].join('\n'));

    setEnvironment('development');
    const Eleventy = require('@11ty/eleventy').default;
    const elev = new Eleventy(consumerDir, out, {
      quietMode: true,
      configPath: false,
      config: (eleventyConfig) => {
        eleventyConfig.setUseTemplateCache(false);
        return configureOmega(eleventyConfig, {
          consumerDir,
          siteData: JSON.parse(fs.readFileSync(path.join(MINI, 'site-data.json'), 'utf8')),
          assetManifest: { js: { main: '/assets/js/main-TEST.js', pages: {} }, css: { main: '/assets/css/main-TEST.css', pages: {}, layouts: {} } },
        });
      },
    });

    let failure = null;
    await elev.toJSON().catch((error) => { failure = error; });
    assert.ok(failure, 'the build fails');
    const text = errorText(failure);
    assert.ok(text.includes('legacy-slug.html'), 'the failure is the page\'s own');
    assert.ok(text.includes('slugify is a Jekyll filter: use omega_slugify'), 'the failure names the successor');
    assert.ok(text.includes('npx omega migrate'), 'and the command that rewrites it');
  });
});
