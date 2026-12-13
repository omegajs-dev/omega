/**
 * A section default is a STRUCTURE default, never live demo copy a brand's own
 * band inherits: an absent sub line renders NOTHING, and the demo line lives in
 * the band's gallery variant. `marketing/bento` is pinned in
 * marketing/bento.test.js.
 *
 * The about layout authors both about bands' real sub lines itself; the about
 * page tests pin that half.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/web/test');
const { Liquid } = require('liquidjs');
const { registerLiquid } = require('../../dist/vendor/template-kit/index.js');

const { registerSectionTags } = require('../../dist/sections.js');
const { buildWith, miniData } = require('../lib/build.js');

const { BASE_THEME } = require('../lib/web-target.js');

/** Fresh engine over the real base layer with a captured warn sink. */
function makeEngine() {
  const warnings = [];
  const engine = new Liquid();
  registerSectionTags(engine, { baseDirs: [BASE_THEME], warn: (message) => warnings.push(message) });
  registerLiquid(engine, {
    site: { brand: { name: 'ACME' } },
    getCollection: () => [],
    getCollectionNames: () => [],
    fileExists: () => false,
    markdown: (content) => content,
    icons: { fontAwesomeDirs: [], aliasFile: null, flagsDir: null, style: 'solid' },
    logos: { dir: '' },
  });
  return { engine, warnings };
}

const SWEPT = [
  {
    id: 'about/timeline',
    body: 'items:\n  - year: "2024"\n    title: "Founded"\n    description: "Two people, one room."\n',
    leaked: 'The moments that shaped how we work.',
    frame: '/test/sections/about/timeline/frames/default-journey',
  },
  {
    id: 'about/principles',
    body: 'items:\n  - title: "Ship it simple"\n    description: "The smallest thing that solves it wins."\n',
    leaked: 'Our working principles, in order.',
    frame: '/test/sections/about/principles/frames/default-principles',
  },
];

/**
 * The three marketing bands the packaged homepage composes WITHOUT copy of its
 * own, so a demo sub line in their defaults would reach every brand's homepage.
 */
const HOMEPAGE_BANDS = [
  {
    id: 'marketing/showcase',
    // Off by default (a family gate), so the band has to be switched on
    // before its head exists at all.
    body: 'enabled: true\n',
    leaked: 'Powerful features designed to accelerate your success',
    frame: '/test/sections/marketing/showcase/frames/alternating-rows',
  },
  {
    id: 'marketing/product-demo',
    body: 'enabled: true\n',
    leaked: 'Explore powerful features that help you succeed',
    frame: '/test/sections/marketing/product-demo/frames/two-tabs',
  },
  {
    id: 'marketing/pricing-cards',
    // Catalog-driven: no plans, no band — so the brand band under test needs
    // a plan the way the layout bridges one in.
    body: 'plans:\n  - id: "starter"\n    name: "Starter"\n    free: true\n',
    leaked: 'Start free, upgrade when it pays for itself.',
    frame: '/test/sections/marketing/pricing-cards/frames/two-plans',
  },
];

/** The section head cluster alone — its wrapper div closes right after it. */
function headOf(html) {
  const start = html.indexOf('omega-section-head');
  return html.slice(start, html.indexOf('</div>', start));
}

describe('sections-default-copy', () => {
  for (const band of SWEPT) {
    test(`about page band ${band.id} inherits no sub line: an absent subheadline renders nothing`, async () => {
      const { engine, warnings } = makeEngine();
      const html = await engine.parseAndRender(`{% section "${band.id}" %}\n${band.body}{% endsection %}`, {});

      assert.ok(!html.includes(band.leaked), 'the demo sentence never reaches a brand band');
      assert.ok(!/<p>[^<]/.test(html.slice(0, html.indexOf('</h2>') + 5)), 'no sub node in the head at all');
      assert.ok(html.includes('<h2 class="omega-display omega-display--section">'), 'the structural head is untouched');
      assert.deepStrictEqual(warnings, []);
    });

    test(`about page band ${band.id} keeps its demo line in the gallery`, async () => {
      const pages = await buildWith(miniData, {}, `default-copy-${band.id.replace('/', '-')}`);
      const frame = pages.get(band.frame);
      assert.ok(frame, `the ${band.id} default variant frame built`);

      assert.ok(frame.includes(band.leaked), 'sample content, where sample content belongs');
    });
  }

  test('an authored sub line still renders on the about page bands', async () => {
    const { engine } = makeEngine();
    for (const band of SWEPT) {
      const html = await engine.parseAndRender(
        `{% section "${band.id}" %}\nsubheadline: "Our own line."\n${band.body}{% endsection %}`,
        {},
      );
      assert.ok(html.includes('Our own line.'), `${band.id} renders the page's own words`);
    }
  });

  for (const band of HOMEPAGE_BANDS) {
    test(`homepage band ${band.id} inherits no sub line: an absent subheadline renders nothing`, async () => {
      const { engine, warnings } = makeEngine();
      const html = await engine.parseAndRender(`{% section "${band.id}" %}\n${band.body}{% endsection %}`, {});

      assert.ok(!html.includes(band.leaked), 'the demo sentence never reaches a brand band');
      assert.ok(!/<p>/.test(headOf(html)), 'no sub node in the head at all');
      assert.ok(html.includes('<h2 class="omega-display omega-display--section">'), 'the structural head is untouched');
      assert.deepStrictEqual(warnings, []);
    });

    test(`homepage band ${band.id} keeps its demo line in the gallery`, async () => {
      const pages = await buildWith(miniData, {}, `default-copy-${band.id.replace('/', '-')}`);
      const frame = pages.get(band.frame);
      assert.ok(frame, `the ${band.id} default variant frame built`);

      assert.ok(frame.includes(band.leaked), 'sample content, where sample content belongs');
    });
  }

  test('an authored sub line still renders on the marketing bands', async () => {
    const { engine } = makeEngine();
    for (const band of HOMEPAGE_BANDS) {
      const html = await engine.parseAndRender(
        `{% section "${band.id}" %}\nsubheadline: "Our own line."\n${band.body}{% endsection %}`,
        {},
      );
      assert.ok(html.includes('Our own line.'), `${band.id} renders the page's own words`);
    }
  });
});
