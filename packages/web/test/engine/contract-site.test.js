/**
 * One classy build over the contract fixture WITHOUT site.meta: nav/footer
 * bind their JSON5 section data, <title> falls back to the brand name, and
 * the consumer's whole src/assets tree ships verbatim, its own favicon set
 * included.
 *
 * Then the brand image: one real `omega build` proves the wiring, and the
 * static copies prove the order in-process: a target's own files win, the
 * brand's brandmark fills in the rest, and nothing is written into the
 * target's source tree.
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const cheerio = require('cheerio');
const sharp = require('sharp');
const assert = require('node:assert/strict');
const { describe, test, before, mkTmp, ownEnv } = require('@omega.js/web/test');

const { findBrandRoot } = require('../../dist/vendor/config/index.js');
const { buildSite } = require('../../dist/build.js');
const { resolveStaticDirs, copyStaticAssets, hasFaviconSet } = require('../../dist/static-assets.js');
const build = require('../../dist/commands/build.js');
const { ensureTarget } = require('../../dist/commands/lib/ensure-target.js');

const { webTarget, CLIENT_ENTRY } = require('../lib/web-target.js');
const SITE = path.join(__dirname, '..', 'fixtures', 'contract-site');
const OUT = mkTmp('omega-static-gaps-');
const siteData = JSON.parse(fs.readFileSync(path.join(SITE, 'site-data.json'), 'utf8'));

let assetsRoot; // the consumer's src/assets stand-in

/**
 * Write a file (and its directories) under the consumer stand-in.
 * @param {string[]} segments
 * @param {string} content
 */
function place(segments, content) {
  const file = path.join(assetsRoot, ...segments);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

/**
 * One classy build of the contract fixture, no site.meta, into `outDir`.
 * @param {string} outDir
 * @param {object[]} staticDirs
 */
async function buildFixture(outDir, staticDirs) {
  await buildSite({
    env: ownEnv({ OMEGA_ENVIRONMENT: 'development' }),
    consumerDir: SITE,
    siteData: {
      ...siteData,
      meta: undefined, // the live playground shape: no meta key anywhere
      theme: { id: 'classy' },
      brand: {
        ...siteData.brand,
        images: { social: 'https://contract.test/assets/images/brand/social.png' },
      },
    },
    outDir,
    clientEntry: CLIENT_ENTRY,
    skipPurge: true,
    staticDirs,
  });
}

// ─── The brand image through the real build ───

// A red disc that never reaches the corners of its box
const BRANDMARK_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><circle cx="50" cy="50" r="40" fill="#ff0000"/></svg>';
/**
 * A brand with one web target; `brand` and `target` add brand-root and target-relative files.
 * @returns {{ brandRoot: string, target: string }}
 */
function brandWithWeb({ brand = {}, target = {} } = {}) {
  const dir = webTarget(target, 'omega-static-brand-', { brand });
  return { brandRoot: path.resolve(dir, '..', '..'), target: dir };
}

/** Run the real `omega build` in `dir`. */
async function buildIn(dir) {
  const previous = process.cwd();
  process.chdir(dir);
  try {
    await build({ logFile: false });
  } finally {
    process.chdir(previous);
  }
}

/** Every file under `dir` but the build's own output, with a digest of its bytes and its mtime. */
function sourceState(dir) {
  const state = {};
  for (const entry of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath, entry.name);
    const relative = path.relative(dir, file);
    if (/^(dist|\.omega|node_modules)(\/|$)/.test(relative)) continue;
    state[relative] = `${crypto.createHash('sha1').update(fs.readFileSync(file)).digest('hex')} ${fs.statSync(file).mtimeMs}`;
  }
  return state;
}

/** Every file under `dir`, relative, with its mtime; empty when the folder is absent. */
function filesWithMtimes(dir) {
  if (!fs.existsSync(dir)) return {};
  return Object.fromEntries(fs.readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name))
    .map((file) => [path.relative(dir, file), fs.statSync(file).mtimeMs]));
}

/** The site paths of the head's favicon and manifest links on a built page. */
function faviconLinks(html) {
  const $ = cheerio.load(html);
  const pathOf = (element) => new URL($(element).attr('href'), 'https://fixture.example.com').pathname;
  return {
    icons: $('link[rel~="icon"], link[rel="apple-touch-icon"]').toArray().map(pathOf),
    manifest: $('link[rel="manifest"]').toArray().map(pathOf),
  };
}

/** The brand with a brandmark and a web target with no image files, built once for the cases that read it. */
let brandmarkOnly;
function brandmarkOnlyBuild() {
  brandmarkOnly ||= (async () => {
    const fixture = brandWithWeb({ brand: { 'assets/logo/brandmark.svg': BRANDMARK_SVG } });
    // The scaffold every verb runs is the target's own business; the record starts after it
    ensureTarget({ projectDir: fixture.target });
    const sourceBefore = sourceState(fixture.target);
    await buildIn(fixture.target);
    return { ...fixture, sourceBefore, dist: path.join(fixture.target, 'dist') };
  })();
  return brandmarkOnly;
}

/**
 * The static copies a build of `target` makes, in-process: the brand root as
 * the build finds it, then resolveStaticDirs and copyStaticAssets into its dist.
 * @returns {Promise<{ staticDirs: object[], dist: string, rootFavicon: boolean }>}
 */
async function shipStatic(target) {
  const staticDirs = await resolveStaticDirs({ brandRoot: findBrandRoot(target), assetsDir: path.join(target, 'src', 'assets'), name: 'Fixture' });
  const dist = path.join(target, 'dist');
  const { rootFavicon } = copyStaticAssets({ staticDirs, outDir: dist });
  return { staticDirs, dist, rootFavicon };
}

describe('static', () => {
  before(async () => {
    assetsRoot = mkTmp('omega-static-');

    // The consumer's own favicon set: site.webmanifest makes it a set
    place(['images', 'favicon', 'favicon.ico'], 'consumer-ico');
    place(['images', 'favicon', 'favicon-32x32.png'], 'consumer-32');
    place(['images', 'favicon', 'site.webmanifest'], '{"name":"Contract"}');
    place(['images', 'hero.png'], 'consumer-hero');
    // Non-image media: the live break was alarm mp3s 404ing
    place(['audio', 'alarm.mp3'], 'consumer-alarm');
    place(['downloads', 'guide.pdf'], 'consumer-guide');
    // Hidden entries: Finder/editor noise sitting in src/assets is not content
    place(['.DS_Store'], 'finder-noise');
    // The PIPELINE's lanes: the asset phase owns dist/assets/{js,css,fonts}
    // (hashed bundles, and fonts pruned to referenced faces), so these must
    // never ride the static copy
    place(['js', 'main.js'], 'raw-source-must-not-ship');
    place(['css', 'main.scss'], 'raw-source-must-not-ship');
    place(['fonts', 'unreferenced.woff2'], 'pruned-face-must-not-return');

    await buildFixture(OUT, await resolveStaticDirs({ brandRoot: null, assetsDir: assetsRoot }));
  });

  test('resolveStaticDirs: core images first, the consumer layer after them, missing sources dropped', async () => {
    const dirs = await resolveStaticDirs({ brandRoot: null, assetsDir: assetsRoot });
    assert.deepStrictEqual(dirs.map((entry) => entry.dest), [
      'assets/images/core', // framework-shipped pictures (exit-popup faces)
      'assets/images', // consumer layer after them, so it wins collisions
      'assets/audio', // …and the rest of src/assets rides with it
      'assets/downloads',
    ]);

    // No consumer assets at all → the framework's own images still ship
    assert.deepStrictEqual((await resolveStaticDirs({ brandRoot: null, assetsDir: path.join(assetsRoot, 'nope') }))
        .map((entry) => entry.dest), ['assets/images/core']);
  });

  test('the whole src/assets tree ships, but never the pipeline-owned lanes', () => {
    assert.strictEqual(fs.readFileSync(path.join(OUT, 'assets', 'audio', 'alarm.mp3'), 'utf8'), 'consumer-alarm', 'audio ships (was silently dropped: 404 on the live site)');
    assert.strictEqual(fs.readFileSync(path.join(OUT, 'assets', 'downloads', 'guide.pdf'), 'utf8'), 'consumer-guide');
    assert.strictEqual(fs.readFileSync(path.join(OUT, 'assets', 'images', 'hero.png'), 'utf8'), 'consumer-hero');

    // js/, css/ and fonts/ belong to the asset phase: its hashed bundles already
    // sit in dist/assets, and a verbatim source copy would land beside them and
    // put the pruned font faces back
    assert.ok(!fs.existsSync(path.join(OUT, 'assets', 'js', 'main.js')), 'js sources never ride the static lane');
    assert.ok(!fs.existsSync(path.join(OUT, 'assets', 'css', 'main.scss')), 'css sources never ride the static lane');
    assert.ok(!fs.existsSync(path.join(OUT, 'assets', 'fonts', 'unreferenced.woff2')), 'fonts never ride the static lane (the assets phase prunes unreferenced faces)');

    // …and neither does hidden noise: the widened lane lists every child of
    // src/assets, and .DS_Store shipped to dist with it
    assert.ok(!fs.existsSync(path.join(OUT, 'assets', '.DS_Store')), 'dotfiles never ship');
  });

  test('the shipped favicon.ico mirrors to the site root (the browser probes /favicon.ico)', () => {
    const root = path.join(OUT, 'favicon.ico');
    assert.ok(fs.existsSync(root), 'root favicon.ico shipped');
    assert.strictEqual(fs.readFileSync(root, 'utf8'), 'consumer-ico', 'the root copy is the shipped one');

    // No favicon set shipped → nothing lands at the root
    const bare = mkTmp('omega-static-bare-');
    copyStaticAssets({ staticDirs: [], outDir: bare });
    assert.ok(!fs.existsSync(path.join(bare, 'favicon.ico')), 'no set, no root favicon');
  });

  test('nav + footer render their section data (JSON5 json-in-_includes)', () => {
    const html = fs.readFileSync(path.join(OUT, 'about.html'), 'utf8');

    // nav.json: links + actions
    assert.ok(html.includes('href="/pricing"'), 'nav links render');
    assert.ok(html.includes('Sign up'), 'nav actions render');

    // footer.json: link groups
    assert.ok(html.includes('About us'), 'footer link groups render');
  });

  test('admin sidebar renders its section data too', () => {
    const html = fs.readFileSync(path.join(OUT, 'admin.html'), 'utf8');
    assert.ok(html.includes('Dashboard'), 'admin sidebar labels render');
    assert.ok(html.includes('href="/admin/verts"'), 'verts card is reachable from the sidebar');
  });

  test('<title> falls back to the brand name: no page ever renders an empty title', () => {
    let sawBrandFallback = false;

    for (const entry of fs.readdirSync(OUT, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.html')) continue;
      const file = path.join(entry.parentPath, entry.name);
      const match = fs.readFileSync(file, 'utf8').match(/<title>([^<]*)<\/title>/);
      if (!match) continue; // pages without a head (bare fragments) are fine
      assert.notStrictEqual(match[1].trim(), '', `${path.relative(OUT, file)}: empty <title>`);
      if (match[1].trim() === 'Contract') sawBrandFallback = true;
    }

    assert.ok(sawBrandFallback, 'at least one page used the brand-name fallback');
  });

  test('head wires the shipped favicon set: webmanifest link + og:image brand fallback', () => {
    const html = fs.readFileSync(path.join(OUT, 'about.html'), 'utf8');
    assert.ok(html.includes('/assets/images/favicon/site.webmanifest'), 'manifest link points at the shipped webmanifest');
    assert.ok(!html.includes('/manifest.json'), 'the old never-emitted /manifest.json link is gone');
    assert.ok(!html.includes('browserconfig.xml') && !html.includes('safari-pinned-tab'), 'legacy favicon tags dropped (no set carries them)');
    assert.ok(html.includes('property="og:image" content="https://contract.test/assets/images/brand/social.png"'), 'og:image falls back to brand.images.social');
  });

  // ─── The brand image: own file, then the brand's brandmark ───
  test('a brandmark and no image files of the target\'s own: the build ships the favicon set, both brandmark files, the social image and /favicon.ico, and the head links them', async () => {
    const { dist } = await brandmarkOnlyBuild();
    const favicons = path.join(dist, 'assets', 'images', 'favicon');

    const set = fs.readdirSync(favicons).sort();
    assert.ok(set.includes('favicon.ico') && set.includes('site.webmanifest'), `the set carries favicon.ico and site.webmanifest (has ${set})`);
    assert.strictEqual(set.filter((file) => file.endsWith('.png')).length, 5, 'and five PNGs');
    const ico = fs.readFileSync(path.join(favicons, 'favicon.ico'));
    assert.deepStrictEqual([...ico.subarray(0, 4)], [0, 0, 1, 0], 'a real ICO');
    assert.ok(fs.readFileSync(path.join(dist, 'favicon.ico')).equals(ico), 'the root /favicon.ico is the set\'s');

    const brand = path.join(dist, 'assets', 'images', 'brand');
    assert.strictEqual((await sharp(path.join(brand, 'brandmark.svg')).metadata()).format, 'svg', 'brandmark.svg');
    for (const name of ['brandmark.png', 'social.png']) {
      const meta = await sharp(path.join(brand, name)).metadata();
      assert.strictEqual(meta.format, 'png', `${name} is a PNG`);
      assert.strictEqual(meta.width, meta.height, `${name} is square`);
    }

    const links = faviconLinks(fs.readFileSync(path.join(dist, 'index.html'), 'utf8'));
    assert.ok(links.icons.length > 0, 'the head carries favicon links');
    assert.deepStrictEqual(links.manifest, ['/assets/images/favicon/site.webmanifest'], 'and the manifest link');
    for (const sitePath of [...links.icons, ...links.manifest]) {
      assert.ok(fs.existsSync(path.join(dist, sitePath)), `${sitePath} is in the build`);
    }

    // The manifest's icon paths resolve against the manifest's own URL
    const manifestUrl = `https://fixture.example.com${links.manifest[0]}`;
    const manifest = JSON.parse(fs.readFileSync(path.join(dist, links.manifest[0]), 'utf8'));
    assert.ok(manifest.icons.length > 0, 'the manifest names its icons');
    for (const icon of manifest.icons) {
      const sitePath = new URL(icon.src, manifestUrl).pathname;
      assert.ok(fs.existsSync(path.join(dist, sitePath)), `manifest icon ${icon.src} (served at ${sitePath}) is in the build`);
    }
  });

  // The company tree as a deploy's runner holds it: the generated layer beside the brand config
  test('a brandmark and a theme only the company holds: the build ships the favicon set made from the one and renders through the other', async () => {
    const carried = 'config/company-resolved';
    const { target } = brandWithWeb({
      brand: {
        'config/omega.json5': `{
          brand: { id: 'fixture', name: 'Fixture', url: 'https://fixture.example.com', description: 'A fixture brand.' },
          company: { id: 'contract-fixture-co' },
          theme: { id: 'company-skin' },
          targets: { web: { type: 'web' } },
        }`,
        [`${carried}.json5`]: `{ config: {}, company: { id: 'contract-fixture-co', name: 'Fixture Co' } }`,
        [`${carried}/assets/logo/brandmark.svg`]: BRANDMARK_SVG,
        [`${carried}/themes/company-skin/_layouts/skin.html`]: '<main id="company-skin">{{ content }}</main>',
      },
      target: { 'src/pages/skin.html': '---\nlayout: skin\npermalink: /skin\n---\nhello' },
    });

    await buildIn(target);

    const dist = path.join(target, 'dist');
    assert.ok(fs.existsSync(path.join(dist, 'assets', 'images', 'favicon', 'site.webmanifest')), 'the favicon set shipped');
    assert.strictEqual(fs.readFileSync(path.join(dist, 'assets', 'images', 'brand', 'brandmark.svg'), 'utf8'), BRANDMARK_SVG);
    assert.match(fs.readFileSync(path.join(dist, 'skin.html'), 'utf8'), /<main id="?company-skin"?>\s*hello/);
  });

  test('`imagemin: false` ships a site\'s images as they are, with no resized copy', async () => {
    const photo = await sharp({ create: { width: 800, height: 600, channels: 3, background: '#3c3cc8' } }).jpeg().toBuffer();
    const { target } = brandWithWeb({
      brand: {
        'config/omega.json5': `{
          brand: { id: 'fixture', name: 'Fixture', url: 'https://fixture.example.com', description: 'A fixture brand.' },
          targets: { web: { type: 'web', imagemin: false } },
        }`,
      },
      target: { 'src/assets/images/photo.jpg': photo },
    });

    await buildIn(target);

    const images = path.join(target, 'dist', 'assets', 'images');
    assert.deepStrictEqual(fs.readdirSync(images).filter((name) => name.startsWith('photo')), ['photo.jpg']);
    assert.ok(fs.readFileSync(path.join(images, 'photo.jpg')).equals(photo), 'byte for byte the brand\'s own file');
  });

  test('the nav takes the brandmark svg the build derived', async () => {
    const { dist } = await brandmarkOnlyBuild();
    const $ = cheerio.load(fs.readFileSync(path.join(dist, 'index.html'), 'utf8'));

    const src = $('a.omega-nav__brand img').attr('src');
    assert.strictEqual(src && src.split('?')[0], '/assets/images/brand/brandmark.svg', 'the nav logo is the vector');
  });

  test('an unchanged brandmark built twice: the second run derives nothing new', async () => {
    const { brandRoot, target } = await brandmarkOnlyBuild();
    const cache = path.join(brandRoot, '.omega', 'cache', 'brand-image');
    const first = filesWithMtimes(cache);
    assert.ok(Object.keys(first).length > 0, 'the first run kept what it derived in the brand-image cache');

    await buildIn(target);

    assert.deepStrictEqual(filesWithMtimes(cache), first, 'no file added, none rewritten');
  });

  test('the brand-image cache removes a folder unused for a day, finished or temp, keeps a newer one, and refreshes the folder in use', async () => {
    const { brandRoot, target } = brandWithWeb({ brand: { 'assets/logo/brandmark.svg': BRANDMARK_SVG } });
    const cache = path.join(brandRoot, '.omega', 'cache', 'brand-image');
    await shipStatic(target);
    const [inUse] = fs.readdirSync(cache);

    const dayAgo = new Date(Date.now() - 25 * 60 * 60 * 1000);
    for (const name of ['old-set', 'old-set.tmp-dead', 'other-target']) {
      fs.mkdirSync(path.join(cache, name));
    }
    for (const name of [inUse, 'old-set', 'old-set.tmp-dead']) {
      fs.utimesSync(path.join(cache, name), dayAgo, dayAgo);
    }

    await shipStatic(target);

    assert.deepStrictEqual(fs.readdirSync(cache).sort(), [inUse, 'other-target'].sort());
    assert.strictEqual(Date.now() - fs.statSync(path.join(cache, inUse)).mtimeMs < 60 * 60 * 1000, true, 'the folder in use was refreshed');
  });

  test('the build writes or changes no file in the target\'s source tree', async () => {
    const { target, sourceBefore } = await brandmarkOnlyBuild();

    assert.deepStrictEqual(sourceState(target), sourceBefore);
  });

  test('a target\'s own favicon set ships unchanged and none is derived', async () => {
    const own = { 'favicon.ico': 'own-ico', 'favicon-32x32.png': 'own-32', 'site.webmanifest': '{"name":"Own"}' };
    const { target } = brandWithWeb({
      brand: { 'assets/logo/brandmark.svg': BRANDMARK_SVG },
      target: Object.fromEntries(Object.entries(own).map(([name, contents]) => [`src/assets/images/favicon/${name}`, contents])),
    });

    const { dist } = await shipStatic(target);

    const favicons = path.join(dist, 'assets', 'images', 'favicon');
    const shipped = Object.fromEntries(fs.readdirSync(favicons).map((name) => [name, fs.readFileSync(path.join(favicons, name), 'utf8')]));
    assert.deepStrictEqual(shipped, own, 'exactly the own set, byte for byte');
    assert.strictEqual(fs.readFileSync(path.join(dist, 'favicon.ico'), 'utf8'), 'own-ico', 'the root copy is the own one');
  });

  test('a target\'s own favicon.ico with no webmanifest: its bytes ship over the derived one, and the rest of the set is derived', async () => {
    const { target } = brandWithWeb({
      brand: { 'assets/logo/brandmark.svg': BRANDMARK_SVG },
      target: { 'src/assets/images/favicon/favicon.ico': 'own-ico' },
    });

    const { dist } = await shipStatic(target);

    const favicons = path.join(dist, 'assets', 'images', 'favicon');
    assert.strictEqual(fs.readFileSync(path.join(favicons, 'favicon.ico'), 'utf8'), 'own-ico', 'the own favicon.ico wins the collision');
    assert.strictEqual(fs.readFileSync(path.join(dist, 'favicon.ico'), 'utf8'), 'own-ico', 'the root copy is the own one');
    const set = fs.readdirSync(favicons).sort();
    assert.ok(set.includes('site.webmanifest'), `the webmanifest derived (has ${set})`);
    const pngs = set.filter((name) => name.endsWith('.png'));
    assert.strictEqual(pngs.length, 5, 'five derived PNGs');
    for (const name of pngs) {
      assert.strictEqual((await sharp(path.join(favicons, name)).metadata()).format, 'png', `${name} is a derived PNG`);
    }
  });

  test('a target\'s own brand/brandmark.png alone ships, and the rest are derived', async () => {
    // A shape no derived brandmark has: derived ones are square
    const ownPng = await sharp({ create: { width: 40, height: 24, channels: 4, background: '#00ff00' } }).png().toBuffer();
    const { target } = brandWithWeb({
      brand: { 'assets/logo/brandmark.svg': BRANDMARK_SVG },
      target: { 'src/assets/images/brand/brandmark.png': ownPng },
    });

    const { dist } = await shipStatic(target);

    const brand = path.join(dist, 'assets', 'images', 'brand');
    const shipped = await sharp(path.join(brand, 'brandmark.png')).metadata();
    assert.deepStrictEqual([shipped.width, shipped.height], [40, 24], 'the own brandmark.png');
    assert.strictEqual((await sharp(path.join(brand, 'brandmark.svg')).metadata()).format, 'svg', 'brandmark.svg derived');
    assert.strictEqual((await sharp(path.join(brand, 'social.png')).metadata()).format, 'png', 'social.png derived');
    const set = fs.readdirSync(path.join(dist, 'assets', 'images', 'favicon'));
    assert.ok(set.includes('site.webmanifest') && set.includes('favicon.ico'), `the favicon set derived (has ${set})`);
  });

  test('a brand with no brandmark and a target with no image files: the static copies pass and the head has no favicon set to link', async () => {
    const { target } = brandWithWeb();

    const { staticDirs, dist, rootFavicon } = await shipStatic(target);

    // The head links its favicons only when hasFaviconSet says a set ships
    assert.strictEqual(hasFaviconSet(staticDirs), false, 'no favicon set to link');
    assert.strictEqual(fs.existsSync(path.join(dist, 'assets', 'images', 'favicon')), false, 'none shipped');
    assert.strictEqual(rootFavicon, false, 'no root /favicon.ico');
  });

  test('a web project with no brand root and no image files of its own: the static copies pass, with no favicon set to link', async () => {
    const project = webTarget({}, 'omega-static-project-');
    assert.strictEqual(findBrandRoot(project), null, 'a framework used on its own');

    const { staticDirs, dist, rootFavicon } = await shipStatic(project);

    assert.strictEqual(hasFaviconSet(staticDirs), false, 'no favicon set to link');
    assert.strictEqual(fs.existsSync(path.join(dist, 'assets', 'images', 'favicon')), false, 'none shipped');
    assert.strictEqual(rootFavicon, false, 'no root /favicon.ico');
  });
});
