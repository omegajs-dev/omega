/**
 * A PRODUCTION build ships no framework developer comments; dev keeps every one.
 * Two lanes carry it, both byproducts of passes that exist for other reasons and
 * could be narrowed without anyone noticing: the production-only HTML minify
 * (src/minify-html.js), and the esbuild bundle (src/assets.js), which emits no
 * source comment in EITHER mode, so only the production floor is pinned there.
 *
 * Third-party LEGAL comments survive on purpose: a build must keep shipping
 * licenses. Comment text inside a STRING is out of any bundler's reach.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, after } = require('@omega.js/web/test');

const { buildAssets } = require('../../dist/assets.js');
const { buildWith: sharedBuildWith, miniData } = require('../lib/build.js');
const { WEB, CORE_DIR, THEMES_DIR, BASE_THEME, CLIENT_ENTRY } = require('../lib/web-target.js');

// Per-process out dir: a second suite run must never wipe this one's
// assets mid-flight.
const JS_OUT = path.join(WEB, '.omega', `comments-js-${process.pid}`);

// The head's own developer notes: the comments no built page may carry. If
// head.html is reworded, pick another line from it.
const HEAD_COMMENTS = ['Meta Variables', 'Prefetch and Preconnect', 'Resolve Image'];

/**
 * Build the js half of the asset pipeline in production mode (no `dev` flag —
 * exactly what `omega build` passes).
 * @returns {Promise<string[]>} every built .js file's contents
 */
async function buildProductionJs() {
  fs.rmSync(JS_OUT, { recursive: true, force: true });
  const themeRoots = [path.join(THEMES_DIR, 'classy'), BASE_THEME];
  await buildAssets({
    layers: [path.join(__dirname, '..', 'fixtures', 'site-assets'), ...themeRoots, CORE_DIR],
    themeRoots,
    sectionRoots: [path.join(__dirname, '..', 'fixtures', 'site-assets'), ...themeRoots],
    themesDir: THEMES_DIR,
    coreDir: CORE_DIR,
    outDir: JS_OUT,
    clientEntry: CLIENT_ENTRY,
    only: 'js',
  });
  return fs.readdirSync(path.join(JS_OUT, 'assets', 'js'), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.js'))
    .map((entry) => fs.readFileSync(path.join(entry.parentPath, entry.name), 'utf8'));
}

describe('production-comments', () => {
  after(() => fs.rmSync(JS_OUT, { recursive: true, force: true }));

  test('production HTML carries no framework comments; dev carries them all', async () => {
    const prod = await sharedBuildWith(miniData, { environment: 'production' }, 'comments-prod');
    const dev = await sharedBuildWith(miniData, {}, 'comments-dev');

    const devHome = dev.get('/');
    for (const note of HEAD_COMMENTS) {
      assert.ok(devHome.includes(note), `dev keeps the head's "${note}" note`);
    }

    // Every .html the production build wrote, not just the home page: one
    // template rendering outside the transform's reach is the whole leak.
    for (const [url, page] of prod) {
      if (!url.endsWith('/') && !url.endsWith('.html')) continue; // meta files ship as rendered
      // IE conditionals are restored verbatim and are the ONE surviving class
      const comments = page.replace(/<!--\[if[\s\S]*?<!\[endif\]-->/g, '').match(/<!--[\s\S]*?-->/g) || [];
      assert.deepStrictEqual(comments, [], `${url} ships no HTML comments`);
    }
    assert.ok(prod.get('/').includes('<!--[if lte IE 11]>'), 'the head IE conditional still survives production');
  });

  test('production JS bundles carry no developer comments; third-party licenses still ship', async () => {
    const prod = await buildProductionJs();

    // The site-assets fixture's page module leads with a block comment naming
    // itself, the shape of every framework module's header
    assert.ok(!prod.some((code) => code.includes('SITE-layer index page module')), 'source comments never reach the bundle');
    // esbuild's own unminified file banners (`// <path>`) name framework paths
    assert.ok(!prod.some((code) => code.includes('// core/js/')), 'no esbuild path banners either');

    // Those two ARE the guarantee: minified output has no newline outside a string,
    // so a lone `// …` line in a production bundle can only sit inside a generated
    // document string (the client's vert srcdoc), the "where the bundler can" case.
    // Scanning for such lines would pin nothing; losing minification is caught here.
    assert.ok(prod.some((code) => code.includes('/*! Bundled license information')), 'third-party licenses still ship');
  });
});
