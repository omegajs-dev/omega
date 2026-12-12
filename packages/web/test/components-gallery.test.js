/**
 * The component gallery (#549, reshaped by #602) — and the /test page split
 * that made room for it.
 *
 * #549 moved the living styleguide off `/test/components` (it had taken the
 * name before components existed as a concept) and put the component library
 * there. #602 is Ian's correction to the SHAPE that landed: one page embedding
 * frames that lived under the SECTION url space read like a second view of
 * `/test/sections`, not a library of its own. So the component gallery MIRRORS
 * the section gallery — an index, one page per entry, frames beside it — in
 * its OWN url space, and `/test/sections/component/…` is gone.
 *
 * Ian's spec addendum (2026-08-26) finished the mirror by HARMONIZING the two
 * spellings: a section entry is `/test/sections/<id>` exactly as a component
 * entry is `/test/components/<id>`, so neither library carries a kind segment
 * the other lacks. The `/test/sections/section/…` spelling goes with it — a
 * dev-only surface, so no redirects.
 *
 * ONE generator serves both kinds: `defaults/showcase/entry.html` and
 * `defaults/showcase/frame.html` paginate the whole library and take their
 * permalink from the entry's own kind-aware url.
 *
 * The gallery rides `defaults/showcase/`, so production emits none of it; the
 * styleguide rides `defaults/pages/` and keeps the dev-page rules it always
 * had (noindex, sitemap-excluded, consumer-suppressible).
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/web/test');

const { KINDS } = require('../dist/sections.js');
const { buildResults, buildWith: sharedBuildWith, miniData, MINI } = require('./lib/build.js');

const buildWith = (siteData, overrides) => sharedBuildWith(siteData, overrides, 'components-gallery-test');

describe('components-gallery', () => {
  test('#602: /test/components is the component INDEX: one row per entry, linking its own page', async () => {
    const pages = await buildWith(miniData);
    const index = pages.get('/test/components');

    assert.ok(index, 'the index page builds');

    // The shell: the fixed model, so the head clears the site masthead
    assert.match(index, /<main[^>]*>\s*<section[^>]*data-omega-showcase-shell/, 'the same top-level section shell the section gallery uses');
    assert.ok(index.includes('aria-label="Component library"'), 'the rail is its own nav landmark');

    // A listing, not a stack: the frames live on the entry pages now
    assert.ok(!index.includes('<iframe'), 'the index embeds nothing: that is what the entry pages are for');
    assert.ok(index.includes('href="/test/components/heading/masthead"'), 'each component links its own page');
    assert.ok(index.includes('href="/test/components/pricing/features"'), 'including the ones a section composes, not a page');

    // Components only, both here and in the section gallery
    assert.ok(!index.includes('/test/sections/marketing/hero'), 'no section entries on the component index');
    assert.ok(index.includes('/test/sections'), 'the section library is one click away');

    // Dev-only surface, like the rest of the gallery
    assert.ok(!(pages.get('/sitemap.xml') || '').includes('/test/components'), 'sitemap clean');
    assert.ok(!(pages.get('/pages.json') || '').includes('/test/components'), 'pages.json clean');
  });

  test('#602: /test/components/<id> is the entry page, with its frames beside it', async () => {
    const pages = await buildWith(miniData);
    const entry = pages.get('/test/components/heading/masthead');

    assert.ok(entry, 'each component has its own page');
    assert.match(entry, /<main[^>]*>\s*<section[^>]*data-omega-showcase-shell/, 'the same shell a section entry wears');
    assert.ok(entry.includes('aria-label="Component library"'), 'the rail is the COMPONENT library on a component page');
    assert.ok(entry.includes('href="/test/components/pricing/features"'), 'the rail links its siblings: no trip back to the index');
    assert.ok(!entry.includes('href="/test/sections/marketing/hero"'), 'and never a section: the rail is its own kind');

    // The frames are this entry's own, under its own url space
    assert.ok(entry.includes('src="/test/components/heading/masthead/frames/eyebrow-accent-sub"'), 'each iframe points at its own frame page');
    assert.ok(entry.includes('loading="lazy"') && entry.includes('data-omega-showcase-frame'), 'lazy, and autosized by the same hook');
    assert.ok(entry.includes('id="variant-eyebrow-accent-sub"'), 'the rail anchor lands on the variant, the entry-page prefix');

    const frame = pages.get('/test/components/heading/masthead/frames/eyebrow-accent-sub');
    assert.ok(frame, 'the frame page builds in the component url space');
    assert.ok(!frame.includes('data-omega-showcase-shell'), 'a frame is the entry alone: no gallery chrome');

    // The schema IS the docs here too
    const features = pages.get('/test/components/pricing/features');
    assert.ok(features.includes('<code>features</code>'), 'the args table renders from the entry\'s own json5');
    assert.ok(features.includes('&quot;definition&quot;: &quot;API requests per month.&quot;'), 'and its variant options show as a copyable block');
  });

  test('#602: the two galleries are the SAME url shape: <index>/<id>, frames beside it, no kind segment anywhere', async () => {
    const pages = await buildWith(miniData);

    // THE route table. Every showcase url a build writes, by which library owns
    // it: the one place both spaces are pinned side by side, so a change to
    // either shape has to be spelled out here first.
    const routes = [...pages.keys()].filter((url) => url.startsWith('/test/sections') || url.startsWith('/test/components'));
    const shapeOf = (base) => ({
      index: routes.filter((url) => url === base),
      entries: routes.filter((url) => url.startsWith(`${base}/`) && !url.includes('/frames/')),
      frames: routes.filter((url) => url.startsWith(`${base}/`) && url.includes('/frames/')),
    });
    const sections = shapeOf('/test/sections');
    const components = shapeOf('/test/components');

    for (const [label, shape] of [['section', sections], ['component', components]]) {
      assert.strictEqual(shape.index.length, 1, `${label}: exactly one index page`);
      assert.ok(shape.entries.length > 0 && shape.frames.length > 0, `${label}: entry pages, and frames beside them`);
      // <base>/<category>/<name> and <base>/<category>/<name>/frames/<slug>:
      // the SAME segment count on both sides, which is what "mirrored" means.
      const depth = (url) => url.split('/').length;
      assert.deepStrictEqual([...new Set(shape.entries.map(depth))], [depth(shape.index[0]) + 2], `${label}: an entry is <index>/<category>/<name>, nothing deeper`);
      assert.deepStrictEqual([...new Set(shape.frames.map(depth))], [depth(shape.index[0]) + 4], `${label}: a frame is <entry>/frames/<slug>`);
    }
    assert.strictEqual(sections.entries.length + components.entries.length, routes.length - sections.frames.length - components.frames.length - 2, 'every showcase url belongs to one of the two libraries');

    // The retired spellings: no kind segment on EITHER side, since sections
    // share the component shape.
    for (const retired of ['/test/sections/component/', '/test/sections/section/']) {
      assert.deepStrictEqual(routes.filter((url) => url.startsWith(retired)), [], `no page is generated under the retired ${retired} url space`);
    }

    const index = pages.get('/test/sections');
    assert.ok(index.includes('href="/test/sections/marketing/hero"'), 'sections link their own pages, at the harmonized url');
    assert.ok(!index.includes('/test/components/heading/masthead'), 'a component entry is not listed on the section index');
    assert.ok(index.includes('/test/components'), 'the component library is one click away');

    const hero = pages.get('/test/sections/marketing/hero');
    assert.ok(hero, 'a section entry page sits directly under its index, like a component one');
    assert.ok(hero.includes('src="/test/sections/marketing/hero/frames/email-capture"'), 'and its frames hang off it');
    assert.ok(!hero.includes('/test/components/heading/masthead'), 'a section rail carries no components either');
  });

  test('every gallery index renders from ONE template, and each gallery hangs its entries off its own url', async () => {
    const results = await buildResults(MINI, miniData, {}, 'components-gallery-one-index');
    const galleries = Object.values(KINDS).map((kind) => kind.gallery);
    const indexes = galleries.map((gallery) => results.find((result) => result.url === gallery.url));

    galleries.forEach((gallery, at) => {
      assert.strictEqual(gallery.url, gallery.base, `${gallery.kind}: an entry is <index>/<id>, so the base IS the index url`);
      assert.ok(indexes[at], `${gallery.kind}: the index page builds at ${gallery.url}`);
      assert.ok(indexes[at].content.includes(`aria-label="${gallery.label}"`), `${gallery.kind}: the index is its own library`);
    });

    const templates = [...new Set(indexes.map((index) => index.inputPath))];
    assert.strictEqual(templates.length, 1, `one index template serves every gallery: ${templates.join(', ')}`);
  });

  test('#549: the styleguide moved to /test/styleguide, whole', async () => {
    const pages = await buildWith(miniData);
    const styleguide = pages.get('/test/styleguide');
    const gallery = pages.get('/test/components');

    assert.ok(styleguide, 'the styleguide builds at its own url');
    assert.ok(styleguide.includes('<title>Styleguide</title>'), 'and says what it is');
    assert.ok(styleguide.includes('--omega-ground'), 'the token sheet came with it');
    assert.ok(styleguide.includes('id="typography"') && styleguide.includes('id="motion"'), 'so did every section of it');
    assert.ok(styleguide.includes('<meta name="robots" content="noindex"/>'), 'still noindex, like every /test page');
    assert.ok(!(pages.get('/sitemap.xml') || '').includes('/test/styleguide'), 'still sitemap-excluded');

    // The name is not shared: the gallery is not the styleguide wearing a rail
    assert.ok(!gallery.includes('id="typography"'), '/test/components is no longer the styleguide');
  });

  test('#549: production ships neither the component gallery nor the styleguide (#554)', async () => {
    const pages = await buildWith(miniData, { environment: 'production' });

    assert.ok(!pages.get('/test/components'), 'the gallery rides the dev-only showcase lane');
    assert.deepStrictEqual([...pages.keys()].filter((url) => url.startsWith('/test/components')), [], 'entry pages and frames with it');
    // The styleguide goes with it: /test/* is development-only, whole.
    assert.ok(!pages.get('/test/styleguide'), 'and the styleguide is a dev surface too now');
  });
});
