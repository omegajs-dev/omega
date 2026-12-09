/**
 * .md composition pages skip the markdown transform (live find 2026-07-19):
 * rendered section HTML pushed through markdown-it grows empty <p> elements
 * at every blank line — REAL grid children that scatter band layouts (both
 * brand homepages' bento/stats broke exactly this way). The engine's
 * omega-composition-liquid preprocessor overrides such pages to liquid;
 * an explicit author templateEngineOverride still wins. Pinned through a
 * real build.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, mkTmp } = require('@omega.js/web/test');

const { buildSite, BARE } = require('./lib/build.js');

const bareData = JSON.parse(fs.readFileSync(path.join(BARE, 'site-data.json'), 'utf8'));

describe('md-composition', () => {
  test('.md body composition: markdown never mangles rendered section HTML', async () => {
    const consumerDir = path.join(mkTmp('omega-mdcomp-'), 'src');
    fs.mkdirSync(path.join(consumerDir, 'pages'), { recursive: true });
    fs.writeFileSync(path.join(consumerDir, 'pages', 'index.md'), [
      '---',
      'layout: blueprint/index',
      'permalink: /',
      '---',
      '',
      '<!-- decorative comment between bands: must not become a paragraph -->',
      '{% section "marketing/stats" %}',
      'items:',
      '  - number: "4"',
      '    label: "Targets"',
      '  - number: "1"',
      '    label: "Config file"',
      '{% endsection %}',
      '',
    ].join('\n'));

    const pages = await buildSite(consumerDir, bareData, { environment: 'development' }, 'md-composition');
    const page = pages.get('/');
    assert.ok(page, 'home page built');
    assert.ok(page.includes('Targets'), 'section items render');
    assert.ok(!/<p>\s*<\/p>/.test(page), 'no empty <p> phantoms from the markdown transform');
    assert.ok(!page.includes('<p>{%'), 'section calls never render as literal paragraphs');
  });
});
