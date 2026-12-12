/**
 * The verts/unit section (docs/web/ads-system.md phase 2) — the base-layer
 * fallback-ladder vert band. Pins: context-free markup (host element + data
 * attrs from args, the standard @hide auth binding), neutral mechanical
 * defaults, §7 asset-lane registration (section.js in the main bundle,
 * section.scss on the omega:sections sheet), library resolution, and the
 * source guards that pin the legacy vert.js lane RETIRED (spec sequencing
 * step 5 — the section + shared client verts module are the one implementation).
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/web/test');
const { Liquid } = require('liquidjs');

const { registerSectionTags, collectSectionAssets, buildSectionLibrary } = require('../dist/sections.js');

const { WEB, THEMES_DIR, BASE_THEME } = require('./lib/web-target.js');
const NEWSFLASH = path.join(THEMES_DIR, 'newsflash');

/** Fresh engine over the real base layer with a captured warn sink. */
function makeEngine(baseDirs = [BASE_THEME]) {
  const warnings = [];
  const engine = new Liquid();
  registerSectionTags(engine, { baseDirs, warn: (message) => warnings.push(message) });
  return { engine, warnings };
}

describe('sections-verts', () => {
  // ─── markup (context-free, args only) ───────────────────────────────────────
  test('verts/unit: args flow to the data-omega-vert vocabulary on the mount host', async () => {
    const { engine, warnings } = makeEngine();
    const html = await engine.parseAndRender(
      '{% section "verts/unit", type: "house", size: "banner", vert_id: "promo1", tags: t, section_class: "my-4" %}',
      { t: ['dev', 'news'] },
    );

    assert.ok(html.includes('data-omega-section="verts/unit"'), 'presence-init root');
    assert.ok(html.includes('data-omega-vert="house"'), 'type arg');
    assert.ok(html.includes('data-omega-vert-size="banner"'), 'size arg');
    assert.ok(html.includes('data-omega-vert-id="promo1"'), 'vert_id pin');
    assert.ok(html.includes('data-omega-vert-tags="dev,news"'), 'tags array joins');
    assert.ok(html.includes('class="my-4"'), 'section_class knob');
    assert.ok(html.includes('class="omega-vert-unit"'), 'inner mount host');
    assert.ok(html.includes('data-omega-bind="@hide auth.user.active"'), 'paying users hide via the standard binding');
    assert.deepStrictEqual(warnings, []);
  });

  test('verts/unit: neutral mechanical defaults: display/rectangle, no pins, no tags attr', async () => {
    const { engine, warnings } = makeEngine();
    const html = await engine.parseAndRender('{% section "verts/unit" %}', {});

    assert.ok(html.includes('data-omega-vert="display"'), 'default type');
    assert.ok(html.includes('data-omega-vert-size="rectangle"'), 'default size');
    assert.ok(!html.includes('data-omega-vert-id'), 'no vert_id attribute without the arg');
    assert.ok(!html.includes('data-omega-vert-tags'), 'no tags attribute without the arg');
    assert.deepStrictEqual(warnings, []);
  });

  // ─── §7 asset lanes + library resolution ────────────────────────────────────
  test('verts/unit: registers both §7 asset lanes from the base layer', () => {
    const assets = collectSectionAssets([BASE_THEME]);
    const entry = assets.find((item) => item.kind === 'section' && item.id === 'verts/unit');

    assert.ok(entry, 'entry collected');
    assert.ok(entry.js && entry.js.endsWith('_sections/verts/unit/section.js'), 'section.js rides the main bundle');
    assert.ok(entry.scss && entry.scss.endsWith('_sections/verts/unit/section.scss'), 'section.scss rides omega:sections');
  });

  test('verts/unit: resolves through the library under BOTH themes: newsflash falls through to base', () => {
    for (const roots of [[BASE_THEME], [NEWSFLASH, BASE_THEME]]) {
      const library = buildSectionLibrary({ baseDirs: roots });
      const entry = library.entries.find((item) => item.kind === 'section' && item.id === 'verts/unit');
      assert.ok(entry, `verts/unit resolves over ${roots.length} layer(s)`);
      assert.strictEqual(entry.source, 'base', 'chips the base layer');
    }
  });

  test('verts/unit: section.js delegates WHOLLY to the shared client verts module (one implementation)', () => {
    const js = fs.readFileSync(path.join(BASE_THEME, '_sections', 'verts', 'unit', 'section.js'), 'utf8');
    assert.ok(js.includes('export default (el, { omega })'), 'takes the host instance from the section init argument');
    assert.ok(!js.includes('@omega.js/web'), 'imports no host instance module');
    assert.ok(js.includes('omega.verts.mount'), 'delegates lazy-arm + ladder to the client verts module');
    assert.ok(!js.includes('IntersectionObserver'), 'no private lazy fork: the module owns the observer');
    assert.ok(!js.includes('createElement'), 'no DOM construction in the section: the module owns the iframe');
  });

  test('verts/unit: the host paints NO chrome: the card inside the frame owns bg, border, radius', () => {
    const scss = fs.readFileSync(path.join(BASE_THEME, '_sections', 'verts', 'unit', 'section.scss'), 'utf8');
    const chrome = /(background|border|border-radius|box-shadow|overflow)\s*:/;

    // Only the iframe reset (display/width/border: 0) may declare anything
    const hostBlock = scss.slice(scss.indexOf('.omega-vert-unit {'), scss.indexOf('iframe {'));
    assert.ok(!chrome.test(hostBlock), 'the unit host declares no surface and no clipping');

    // A theme sheet radius clips the card's own corners: none may exist
    const offenders = [];
    const scan = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          scan(full);
        } else if (entry.name.endsWith('.scss')) {
          const contents = fs.readFileSync(full, 'utf8');
          const block = contents.match(/\.omega-vert-unit\s*\{[^}]*\}/g) || [];
          if (block.some((rule) => chrome.test(rule))) {
            offenders.push(path.relative(WEB, full));
          }
        }
      }
    };
    [path.join(THEMES_DIR, 'classy', 'css'), path.join(NEWSFLASH, 'css')].forEach(scan);

    assert.deepStrictEqual(offenders, [], 'no theme sheet dresses the vert host');
  });

  // ─── the legacy is retired (step 5) ─────────────────────────────────────────
  test('spec step 5 taken: legacy vert.js, popupads.js + adunits includes are GONE', () => {
    for (const relative of ['core/js/modules/vert.js', 'core/js/modules/popupads.js', 'core/_includes/modules/adunits']) {
      assert.ok(!fs.existsSync(path.join(WEB, relative)), `${relative} deleted`);
    }
  });

  test('no packaged source references the retired legacy lane', () => {
    const roots = ['core', 'defaults', 'themes'].map((dir) => path.join(WEB, dir));
    const offenders = [];

    const scan = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          scan(full);
        } else if (/\.(js|html|scss|json5?|md)$/.test(entry.name)) {
          const contents = fs.readFileSync(full, 'utf8');
          if (/vert\.bundle|adunits\/|popupads/.test(contents)) {
            offenders.push(path.relative(WEB, full));
          }
        }
      }
    };
    roots.forEach(scan);

    assert.deepStrictEqual(offenders, [], 'no vert.bundle/adunits/popupads references remain in packaged layers');
  });
});
