/**
 * The head cluster's accent, everywhere it has a headline.
 *
 * `headline_accent` is accepted wherever a headline exists and rides one <em>
 * mechanism, so a page's split copy never warns as unknown or loses its tail.
 * The pricing page's inline FAQ head takes the same forward, pinned in
 * pages/pricing/products.test.js, where the page builds.
 */
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/web/test');
const { Liquid } = require('liquidjs');
const { registerLiquid } = require('../../dist/vendor/template-kit/index.js');
const { resolveFontAwesomeRoots } = require('../../dist/vendor/devkit/icons.js');

const { registerSectionTags } = require('../../dist/sections.js');

const { CORE_DIR, BASE_THEME } = require('../lib/web-target.js');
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

// The five bands that rendered a headline and dropped its accent, each with
// the minimum body that puts the band on the page.
const DROPPERS = [
  ['marketing/bento', 'items:\n  - type: default\n    icon: bolt\n    title: "Fast by default"\n    description: "Static output."\n'],
  ['marketing/product-demo', 'enabled: true\ntabs:\n  - id: "one"\n    label: "Overview"\n    features: ["Fast"]\n'],
  ['marketing/showcase', 'enabled: true\nitems:\n  - title: "One config"\n    description: "Every surface."\n'],
  ['about/timeline', 'items:\n  - year: "2017"\n    title: "The beginning"\n    description: "Day one."\n'],
  ['about/principles', 'items:\n  - title: "Ship it simple"\n    description: "The smallest thing wins."\n'],
];

describe('sections-headline-accent', () => {
  for (const [name, body] of DROPPERS) {
    test(`${name} accepts headline_accent, warn-free`, async () => {
      const { engine, warnings } = makeEngine();
      const html = await engine.parseAndRender(
        `{% section "${name}" %}\nheadline: "What builders"\nheadline_accent: "say"\n${body}{% endsection %}`,
        {},
      );

      assert.ok(html.includes('What builders'), 'headline copy renders');
      assert.ok(html.includes('<em>say</em>'), 'headline_accent rides the same <em> accent mechanism as the siblings');
      assert.deepStrictEqual(warnings, [], 'ported head copy no longer warns as unknown');
    });
  }

  test('a band without accent copy renders exactly as it always did', async () => {
    const { engine, warnings } = makeEngine();
    const html = await engine.parseAndRender(
      `{% section "about/principles" %}\nheadline: "What we stand for"\nitems:\n  - title: "Ship it simple"\n    description: "The smallest thing wins."\n{% endsection %}`,
      {},
    );

    assert.ok(html.includes('What we stand for'), 'the headline is the whole heading');
    assert.ok(!html.includes('<em>'), 'no empty accent tail without accent copy');
    assert.deepStrictEqual(warnings, []);
  });
});
