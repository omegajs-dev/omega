/**
 * Permalink collisions: two files cannot own one URL. A consumer page claiming a
 * default page's permalink is the intended override, never a collision. What is
 * left is real: two consumer pages claiming one URL, and a consumer page that
 * lands on a default page's URL by a DIFFERENT spelling (`/about` vs
 * `/about.html`), where both files would ship the same page.
 *
 * Detection is pure (this file); the diagnostic (loud in dev, a build failure in
 * production) is decisions.test.js.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, mkTmp, ownEnv } = require('@omega.js/web/test');

const { servedUrl, findPermalinkCollisions } = require('../../../dist/consumer-scan.js');
const { configureOmega } = require('../../../dist/index.js');

const collisionsOf = (input) => findPermalinkCollisions(input).map((collision) => ({
  url: collision.url,
  claims: collision.claims.map((claim) => claim.label).sort(),
}));

// ---- Through the engine: a collision found at config time is a diagnostic in
// dev and a dead build in production.

const SITE_DATA = {
  url: 'http://localhost:4000',
  brand: { id: 'clash', name: 'ClashCo' },
  meta: { title: 'ClashCo', description: 'Collision test brand' },
};

// A consumer app whose pages collide, over a packaged tree with one default
// page — the whole collision surface, nothing else.
function app(pages) {
  const root = mkTmp('omega-collide-');
  const packaged = mkTmp('omega-collide-pkg-');

  for (const [relative, contents] of Object.entries(pages)) {
    const abs = path.join(root, 'src', relative);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, contents);
  }
  fs.mkdirSync(path.join(packaged, 'themes', 'classy'), { recursive: true });
  fs.mkdirSync(path.join(packaged, 'defaults', 'showcase'), { recursive: true });
  for (const set of ['sample-posts', 'sample-team', 'sample-updates']) {
    fs.mkdirSync(path.join(packaged, 'defaults', set), { recursive: true });
  }
  const defaultPage = path.join(packaged, 'defaults', 'pages', 'about.html');
  fs.mkdirSync(path.dirname(defaultPage), { recursive: true });
  fs.writeFileSync(defaultPage, '---\npermalink: /about.html\n---\n<p>default about</p>');

  return {
    consumerDir: path.join(root, 'src'),
    themesDir: path.join(packaged, 'themes'),
    coreDir: path.join(packaged, 'core'),
    defaultsDir: path.join(packaged, 'defaults'),
  };
}

const noop = () => {};
const stubConfig = () => {
  const config = {
    addWatchTarget: noop, setLiquidOptions: noop, setIncludesDirectory: noop, amendLibrary: noop,
    addGlobalData: noop, addPreprocessor: noop, addFilter: noop, addUrlTransform: noop,
    addTransform: noop, addTemplate: noop, addCollection: noop, on: noop, ignores: new Set(),
    // Eleventy hands a function plugin the config itself.
    addPlugin: (plugin, ...args) => plugin(config, ...args),
  };
  return config;
};

const configure = (fixture, environment) => configureOmega(stubConfig(), {
  consumerDir: fixture.consumerDir,
  siteData: SITE_DATA,
  themesDir: fixture.themesDir,
  coreDir: fixture.coreDir,
  defaultsDir: fixture.defaultsDir,
  env: ownEnv({ OMEGA_ENVIRONMENT: environment }),
  assetManifest: { js: { pages: {} }, css: { pages: {}, layouts: {} } },
});

describe('permalink-collisions', () => {
  test('servedUrl: the URL a permalink is actually served at', () => {
    assert.strictEqual(servedUrl('/about'), '/about');
    assert.strictEqual(servedUrl('/about.html'), '/about', 'the engine strips .html from every rendered URL');
    assert.strictEqual(servedUrl('/about/'), '/about');
    assert.strictEqual(servedUrl('/blog/index.html'), '/blog', 'an index output collapses to its directory');
    assert.strictEqual(servedUrl('/'), '/');
    assert.strictEqual(servedUrl('/index.html'), '/');
  });

  test('two consumer pages claiming one URL collide', () => {
    assert.deepStrictEqual(collisionsOf({
      pages: [
        { label: 'pages/about.md', url: '/about' },
        { label: 'pages/company/about.md', url: '/about/' },
      ],
      framework: [],
    }), [{ url: '/about', claims: ['pages/about.md', 'pages/company/about.md'] }]);
  });

  test('consumer pages at distinct URLs never collide', () => {
    assert.deepStrictEqual(collisionsOf({
      pages: [
        { label: 'pages/about.md', url: '/about' },
        { label: 'pages/contact.md', url: '/contact' },
      ],
      framework: [{ label: 'defaults/pages/pricing.md', url: '/pricing' }],
    }), []);
  });

  test('a consumer page overriding a default page at the same permalink is not a collision', () => {
    assert.deepStrictEqual(collisionsOf({
      pages: [{ label: 'pages/about.md', url: '/about' }],
      framework: [{ label: 'defaults/pages/about.md', url: '/about' }],
    }), [], 'suppression IS the override mechanism: the default page never renders');
  });

  test('a consumer page landing on a default page URL by a different spelling collides', () => {
    assert.deepStrictEqual(collisionsOf({
      pages: [{ label: 'pages/about.md', url: '/about' }],
      framework: [{ label: 'defaults/pages/about.md', url: '/about.html' }],
    }), [{ url: '/about', claims: ['defaults/pages/about.md', 'pages/about.md'] }], 'the permalinks differ, so suppression never fires: both files ship the same page');
  });

  test('a suppressed default page is not re-reported against a second consumer claim', () => {
    assert.deepStrictEqual(collisionsOf({
      pages: [
        { label: 'pages/about.md', url: '/about' },
        { label: 'pages/company/about.md', url: '/about.html' },
      ],
      framework: [{ label: 'defaults/pages/about.md', url: '/about' }],
    }), [{ url: '/about', claims: ['pages/about.md', 'pages/company/about.md'] }], 'the default page is suppressed by the exact-match claim: the two consumer pages are the collision');
  });

  test('a production build dies on a collision the config scan found', () => {
    const fixture = app({
      'pages/about.md': '---\npermalink: /about\n---\nabout',
      'pages/company/about.md': '---\npermalink: /about/\n---\nabout',
    });

    assert.throws(() => configure(fixture, 'production'), { message: /Permalink collision at \/about/ });
  });

  test('the same brand builds in dev: loud, not fatal', () => {
    const fixture = app({
      'pages/about.md': '---\npermalink: /about\n---\nabout',
      'pages/company/about.md': '---\npermalink: /about/\n---\nabout',
    });

    assert.doesNotThrow(() => configure(fixture, 'development'), 'a dev server keeps serving: the diagnostic is how the brand learns about it');
  });

  test('two pages with permalink: false have no address, so a production build does not stop on them', () => {
    const fixture = app({
      'pages/parts/one.md': '---\npermalink: false\n---\none',
      'pages/parts/two.md': '---\npermalink: false\n---\ntwo',
    });

    assert.doesNotThrow(() => configure(fixture, 'production'));
  });

  test('a clean brand never trips the check, and the default page it overrides is suppressed', () => {
    const fixture = app({ 'pages/about.md': '---\npermalink: /about.html\n---\nabout' });

    assert.deepStrictEqual(configure(fixture, 'production').suppressed, ['/about.html'], 'the exact permalink is the override: the default page steps aside, silently');
  });
});
