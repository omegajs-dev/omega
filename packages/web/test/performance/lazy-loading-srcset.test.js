/**
 * The runtime lazy-loader's srcset rewrite (`core/js/core/lazy-loading.js`): the
 * two BUILD passes defer `data-srcset` to this lane, so a candidate URL carrying
 * a legal comma (a `data:` payload, a `?w=100,200` query) must survive it whole.
 * The grammar is `core/js/libs/srcset.js`, the ESM twin of `src/srcset.js`.
 *
 * Each case boots the real loader over one element in a page of its own, so the
 * browser's own observer is what brings it into view.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { describe, test, PAGE_CONFIG, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const { brandPage } = require('../lib/brand-page.js');
const { CORE_DIR } = require('../lib/web-target.js');

const ENTRY = path.join(CORE_DIR, 'js', 'core', 'lazy-loading.js');

// The build stamp the runtime cache-buster appends, fixed so the expected
// output is written out in full.
const BUILD_TIME = 1699;

// The images a case's ladder may make the browser fetch: no site serves them.
const NO_IMAGES = Object.fromEntries(['hero.png', 'shot-320px.webp', 'shot-1024px.webp'].map((name) => [`/assets/images/${name}`, { abort: true }]));

/**
 * Boot the real loader on a page holding one `<picture>` whose source is lazy,
 * and hand back the srcset it wrote once the source came into view.
 */
async function rewriteSrcset(t, value) {
  const { call } = await brandPage({
    url: 'https://brand.test/pricing',
    html: `<picture><source data-lazy="@srcset ${value}"><img alt="A shot" width="64" height="64"></picture>`,
    routes: NO_IMAGES,
    modules: { lazy: ENTRY },
    config: { ...PAGE_CONFIG, buildTime: BUILD_TIME },
  });
  await call(({ lazy, omega }) => { lazy.default({ omega }); });

  return t.waitFor(async () => {
    const srcset = await call(() => document.querySelector('source').srcset);
    assert.notStrictEqual(srcset, '', 'the source was loaded');
    return srcset;
  }, { timeout: SPAWN_TIMEOUT });
}

describe('lazy-loading-srcset', () => {
  // The two grammar files are format TWINS (each says so at the top): one lane is
  // CJS build-time, the other ESM browser code, and they must agree on what a
  // candidate is or the passes and the runtime cut markup differently.
  test('the browser grammar twin and the build-time original parse identically', () => {
    const { mapSrcset: buildTime } = require('../../dist/srcset.js');
    const { mapSrcset: runtime } = require('../../core/js/libs/srcset.js');

    const cases = [
      'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7 1x, /b.png 2x',
      '/a.png?w=100,200 1x, /b.png 2x',
      '/a.png 320w, /b.png 1024w',
      '/a.png,/b.png',
      '  /a.png   ,,  /b.png 2x  ',
      '/a.png calc(100vw - (2 * 1rem)), /b.png 2x',
      '',
    ];

    for (const value of cases) {
      assert.strictEqual(runtime(value, (url) => `${url}#x`), buildTime(value, (url) => `${url}#x`), `same parse: ${value}`);
    }
  });

  test('runtime lazy-loader: a data-URI candidate survives the rewrite whole', async (t) => {
    const dataUri = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

    const srcset = await rewriteSrcset(t, `${dataUri} 1x, /assets/images/hero.png 2x`);

    assert.ok(srcset.startsWith(dataUri), `the base64 payload arrives in one piece: ${srcset}`);
    assert.strictEqual(srcset.split(', ').length, 2, 'two candidates: the comma inside the payload is not a boundary');
    assert.ok(srcset.endsWith(`https://brand.test/assets/images/hero.png?cb=${BUILD_TIME} 2x`), `the second candidate is intact: ${srcset}`);
  });

  test('runtime lazy-loader: a comma in a candidate’s query is not a boundary either', async (t) => {
    const srcset = await rewriteSrcset(t, '/assets/images/hero.png?w=100,200 1x');

    assert.strictEqual(srcset, `https://brand.test/assets/images/hero.png?w=100%2C200&cb=${BUILD_TIME} 1x`);
  });

  // The runtime cache-buster needs the locality guard too: without it, the payload
  // the splitter keeps whole is corrupted one step later by a `?cb=` appended to
  // it. It skips exactly what the build-time pass skips.
  test('runtime lazy-loader: a data: URI is never cache-busted: byte-identical through the rewrite', async (t) => {
    const dataUri = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

    const srcset = await rewriteSrcset(t, `${dataUri} 1x, /assets/images/hero.png 2x`);

    assert.strictEqual(srcset, `${dataUri} 1x, https://brand.test/assets/images/hero.png?cb=${BUILD_TIME} 2x`);
  });

  test('runtime lazy-loader: blob: and external candidates are left alone too', async (t) => {
    const blob = 'blob:https://brand.test/2c8f0e1a-0c1b-4f2e-9a6d-3b7c8d9e0f11';

    const srcset = await rewriteSrcset(t, `${blob} 1x, https://cdn.example.com/hero.png 2x, //cdn.example.com/wide.png 3x`);

    assert.strictEqual(srcset, `${blob} 1x, https://cdn.example.com/hero.png 2x, //cdn.example.com/wide.png 3x`);
  });

  test('runtime lazy-loader: an ordinary ladder rewrites exactly as it always did', async (t) => {
    const srcset = await rewriteSrcset(t, '/assets/images/shot-320px.webp 320w, /assets/images/shot-1024px.webp 1024w');

    assert.strictEqual(srcset, [
      `https://brand.test/assets/images/shot-320px.webp?cb=${BUILD_TIME} 320w`,
      `https://brand.test/assets/images/shot-1024px.webp?cb=${BUILD_TIME} 1024w`,
    ].join(', '));
  });
});
