/**
 * marketing/bento — the closing CTA and the two superheadline shapes,
 * the neutral subheadline default, linked tiles and the band's
 * auto-numbering.
 *
 * cta_button renders in the sibling button idiom and honors the `enabled` gate hero's
 * secondary button uses. The eyebrow takes a string or `{ icon, text }`, and renders
 * words only: an authored icon is ignored. Demo copy lives in the gallery variant,
 * never in a default. A tile with href IS the anchor, and band-level `numbered`
 * counts the tiles.
 */
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/web/test');
const { Liquid } = require('liquidjs');
const { registerLiquid } = require('../../../dist/vendor/template-kit/index.js');
const { resolveFontAwesomeRoots } = require('../../../dist/vendor/devkit/icons.js');

const { registerSectionTags } = require('../../../dist/sections.js');
const { buildWith, miniData } = require('../../lib/build.js');

const { CORE_DIR, BASE_THEME } = require('../../lib/web-target.js');
const CORE_ICONS = path.join(CORE_DIR, 'icons');

/** Fresh engine over the real base layer, wired like src/engine.js does. */
function makeEngine() {
  const warnings = [];
  const engine = new Liquid();
  const fa = resolveFontAwesomeRoots();
  registerSectionTags(engine, { baseDirs: [BASE_THEME], warn: (message) => warnings.push(message) });
  registerLiquid(engine, {
    icons: {
      fontAwesomeDirs: [CORE_ICONS, ...fa.svgsDirs],
      aliasFile: fa.aliasFile,
      flagsDir: path.join(CORE_ICONS, 'flags'),
      style: 'solid',
    },
  });
  return { engine, warnings };
}

const ITEMS = 'items:\n  - type: default\n    icon: fa-solid fa-bolt\n    title: "Fast by default"\n    description: "Static output, tuned assets."\n';

describe('sections-bento', () => {
  test('cta_button renders the closing CTA in the sibling button idiom, warn-free', async () => {
    const { engine, warnings } = makeEngine();
    const html = await engine.parseAndRender(
      `{% section "marketing/bento" %}\n${ITEMS}cta_button:\n  text: "See every feature"\n  href: "/features"\n{% endsection %}`,
      {},
    );

    assert.ok(html.includes('<a href="/features" class="btn btn-adaptive btn-lg omega-hover-nudge">'), 'the shared closing-CTA button idiom');
    assert.ok(html.includes('See every feature'), 'the button is named by its own copy');
    assert.ok(html.includes('<span class="omega-nudge ms-2"><i class="fa-solid fa-arrow-right fa-sm"></i>'), 'the arrow nudge rides along');
    assert.deepStrictEqual(warnings, [], 'the ported CTA no longer warns as unknown');
  });

  test('cta_button honors the enabled gate, and absence renders no button at all', async () => {
    const { engine, warnings } = makeEngine();

    const disabled = await engine.parseAndRender(
      `{% section "marketing/bento" %}\n${ITEMS}cta_button:\n  enabled: false\n  text: "See every feature"\n  href: "/features"\n{% endsection %}`,
      {},
    );
    assert.ok(!disabled.includes('See every feature'), 'enabled: false suppresses the CTA');
    assert.ok(!disabled.includes('omega-hover-nudge'), 'no orphan button shell');

    const none = await engine.parseAndRender(`{% section "marketing/bento" %}\n${ITEMS}{% endsection %}`, {});
    assert.ok(!none.includes('omega-hover-nudge'), 'no cta_button → no closing CTA');
    assert.deepStrictEqual(warnings, []);
  });

  test('superheadline takes BOTH shapes: the string unchanged, the object rendering its text alone', async () => {
    const { engine, warnings } = makeEngine();

    const plain = await engine.parseAndRender(
      `{% section "marketing/bento" %}\nsuperheadline: "Why ACME"\n${ITEMS}{% endsection %}`,
      {},
    );
    assert.ok(plain.includes('<span class="omega-micro">Why ACME</span>'), 'the string form renders exactly as before');

    const object = await engine.parseAndRender(
      `{% section "marketing/bento" %}\nsuperheadline:\n  icon: "rocket"\n  text: "Why ACME"\n${ITEMS}{% endsection %}`,
      {},
    );
    // The superheadline is TEXT, always: an authored
    // icon is ignored on the way in, never an error. TILE icons are untouched.
    assert.ok(object.includes('<span class="omega-micro">Why ACME</span>'), 'the object form renders its label alone');
    assert.ok(!object.includes('fa-rocket'), 'the authored eyebrow icon is dropped, not rendered');
    assert.ok(object.includes('fa-bolt'), 'while the tile keeps its own feature icon');
    assert.ok(!object.includes('[object Object]'), 'never the raw object');
    assert.deepStrictEqual(warnings, [], 'the object shape carries no type warning');
  });

  test('an absent subheadline renders NOTHING: no demo line inherited', async () => {
    const { engine, warnings } = makeEngine();
    const html = await engine.parseAndRender(`{% section "marketing/bento" %}\n${ITEMS}{% endsection %}`, {});

    const head = html.slice(0, html.indexOf('omega-bento'));
    assert.ok(!html.includes('A complete foundation'), 'the old demo default is gone from the band');
    assert.ok(!/<p>/.test(head), 'no sub node in the head at all: absence is nothing, not a fallback');
    assert.ok(head.includes('<h2 class="omega-display omega-display--section">'), 'the structural head is untouched');
    assert.deepStrictEqual(warnings, []);
  });

  test('an authored subheadline still renders its own line', async () => {
    const { engine } = makeEngine();
    const html = await engine.parseAndRender(
      `{% section "marketing/bento" %}\nsubheadline: "Eight services, one team."\n${ITEMS}{% endsection %}`,
      {},
    );

    assert.ok(html.includes('<p>Eight services, one team.</p>'), 'the brand\'s own line lands in the head');
  });

  test('the demo line lives in the gallery variant', async () => {
    const pages = await buildWith(miniData, {}, 'bento-args-test');
    const frame = pages.get('/test/sections/marketing/bento/frames/default-grid');
    assert.ok(frame, 'the default-grid variant frame built');

    assert.ok(frame.includes('A complete foundation that stays out of your way'), 'sample content, where sample content belongs');
  });

  test('a tile with href IS the anchor: one wrapping link, interactive states, no nested anchor', async () => {
    const { engine, warnings } = makeEngine();
    const html = await engine.parseAndRender(
      '{% section "marketing/bento" %}\nitems:\n'
      + '  - icon: fa-solid fa-bolt\n    title: "Solutions"\n    description: "What we build."\n    href: "/solutions"\n'
      + '{% endsection %}',
      {},
    );

    assert.strictEqual((html.match(/<a /g) || []).length, 1, 'exactly ONE anchor: the tile itself, nothing nested');
    assert.ok(/<a href="\/solutions" class="omega-tile[^"]*\bomega-interactive\b[^"]*" data-omega-reveal>/.test(html), 'the tile wears the shared whole-surface click affordance');
    assert.ok(!html.includes('<div class="omega-tile '), 'no div tile beside the anchor one');
    assert.ok(html.includes('<span class="omega-tile__title">Solutions</span>'), 'the tile body is unchanged inside the link');
    assert.ok(html.includes('<p class="omega-tile__desc">What we build.</p>'), 'description and all');
    assert.deepStrictEqual(warnings, [], 'href is a declared item key: no warning');
  });

  test('no href: a plain div, no anchor, no interactive class', async () => {
    const { engine, warnings } = makeEngine();
    const html = await engine.parseAndRender(`{% section "marketing/bento" %}\n${ITEMS}{% endsection %}`, {});

    assert.ok(html.includes('<div class="omega-tile '), 'the plain tile is a div');
    assert.ok(!html.includes('<a '), 'no anchor anywhere: no cta_button, no linked tile');
    assert.ok(!html.includes('omega-interactive'), 'and no click affordance on a tile that does not click');
    assert.deepStrictEqual(warnings, []);
  });

  test('numbered: true counts the tiles 1..N by position', async () => {
    const { engine, warnings } = makeEngine();
    const html = await engine.parseAndRender(
      '{% section "marketing/bento" %}\nnumbered: true\nitems:\n'
      + '  - title: "Discover"\n    description: "We listen first."\n'
      + '  - title: "Design"\n    description: "Then we draw it."\n'
      + '  - title: "Deliver"\n    description: "Then we ship it."\n'
      + '{% endsection %}',
      {},
    );

    const ordinals = [...html.matchAll(/<span class="omega-tile__ordinal">(\d+)<\/span>/g)].map((m) => m[1]);
    assert.deepStrictEqual(ordinals, ['1', '2', '3'], 'one ordinal per tile, in composition order');

    const first = html.indexOf('Discover');
    const second = html.indexOf('Design');
    assert.ok(html.indexOf('>1<') < first && first < html.indexOf('>2<') && html.indexOf('>2<') < second, 'each number rides its own tile');
    assert.deepStrictEqual(warnings, [], 'numbered is a declared band arg');
  });

  test('an unnumbered band renders no ordinals at all', async () => {
    const { engine } = makeEngine();
    const html = await engine.parseAndRender(`{% section "marketing/bento" %}\n${ITEMS}{% endsection %}`, {});

    assert.ok(!html.includes('omega-tile__ordinal'), 'the default band is exactly what it was');
  });
});
