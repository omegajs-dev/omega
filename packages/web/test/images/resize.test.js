/**
 * The responsive image matrix (src/imagemin.js), against REAL encoded images:
 *   - 8 outputs per jpg/jpeg/png (320/640/1024/original × source-format +
 *     webp), quality 80, upscaling allowed so every variant name exists
 *   - gif/svg (and the favicon dir) ship verbatim, byte-identical
 *   - a picture keeps its name, an ending in capitals included, from the cache too
 *   - a photo saved lying down, with the note that turns it, ships upright
 *   - content-addressed cache: byte-identical on a warm rerun, stale entries pruned
 *   - a file sharp can't decode warns and stays verbatim, never a failed build
 *   - devImageFallback: dev rewrites missing variant URLs to the original
 * The no-imagemin path is pinned by engine/contract-site.test.js (its text-byte "pngs" never decode).
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const {
  describe, test, before, mkTmp, ownEnv,
} = require('@omega.js/web/test');
const sharp = require('sharp');
const jetpack = require('fs-jetpack');
const yaml = require('js-yaml');
const { processImages, devImageFallback } = require('../../dist/imagemin.js');
const { CLIENT_ENTRY } = require('../lib/web-target.js');

let sourceDir; // pristine sources (simulates src/assets/images post-copy)
let imagesDir; // the working dist/assets/images tree processImages mutates
let cacheDir;
let firstRun; // result of the cold run
let firstHero320; // bytes of hero-320px.jpg from the cold run (cache determinism pin)

// What ships of UPPER.JPG, and what imagesDir holds of it, each name as the disk spells it
const UPPER = ['UPPER-1024px.JPG', 'UPPER-1024px.webp', 'UPPER-320px.JPG', 'UPPER-320px.webp', 'UPPER-640px.JPG', 'UPPER-640px.webp', 'UPPER.JPG', 'UPPER.webp'];
const shippedUpper = () => fs.readdirSync(imagesDir).filter((name) => /^upper/i.test(name)).sort();

/** Reset imagesDir to a pristine copy of sourceDir. */
function restage() {
  jetpack.remove(imagesDir);
  jetpack.copy(sourceDir, imagesDir);
}

// ─── devImageFallback: dev serves originals for missing variant URLs ─────────

/** Run the middleware over a url and return the (possibly rewritten) req.url. */
function rewrite(middleware, url) {
  const req = { url };
  let nextCalled = false;
  middleware(req, {}, () => { nextCalled = true; });
  assert.ok(nextCalled, `${url}: middleware always falls through to next()`);
  return req.url;
}

describe('imagemin', () => {
  before(async () => {
    const base = mkTmp('omega-imagemin-');
    sourceDir = path.join(base, 'sources');
    imagesDir = path.join(base, 'dist-images');
    cacheDir = path.join(base, 'cache');

    // Real images, varied shapes: downscale + upscale + alpha + uppercase ext
    await sharp({ create: { width: 1600, height: 900, channels: 3, background: { r: 200, g: 40, b: 40 } } })
      .jpeg().toFile(path.join(jetpack.dir(sourceDir).path(), 'hero.jpg'));
    await sharp({ create: { width: 200, height: 100, channels: 4, background: { r: 0, g: 120, b: 255, alpha: 0.5 } } })
      .png().toFile(path.join(jetpack.dir(path.join(sourceDir, 'sub')).path(), 'logo.png'));
    await sharp({ create: { width: 400, height: 300, channels: 3, background: { r: 10, g: 200, b: 10 } } })
      .jpeg().toFile(path.join(sourceDir, 'UPPER.JPG'));
    await sharp({ create: { width: 50, height: 50, channels: 3, background: { r: 1, g: 2, b: 3 } } })
      .gif().toFile(path.join(sourceDir, 'anim.gif'));
    await sharp({ create: { width: 32, height: 32, channels: 3, background: { r: 9, g: 9, b: 9 } } })
      .png().toFile(path.join(jetpack.dir(path.join(sourceDir, 'favicon')).path(), 'favicon-32x32.png'));
    jetpack.write(path.join(sourceDir, 'icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');

    restage();
    firstRun = await processImages({ imagesDir, cacheDir });
    firstHero320 = jetpack.read(path.join(imagesDir, 'hero-320px.jpg'), 'buffer');
  });

  test('imagemin: the 8-output matrix per responsive image, correct dimensions + formats', async () => {
    assert.deepStrictEqual({ images: firstRun.images, processed: firstRun.processed, fromCache: firstRun.fromCache, failed: firstRun.failed, outputs: firstRun.outputs }, { images: 3, processed: 3, fromCache: 0, failed: 0, outputs: 24 });

    // hero.jpg: full matrix, exact widths, webp really is webp
    const hero320 = await sharp(path.join(imagesDir, 'hero-320px.jpg')).metadata();
    assert.strictEqual(hero320.width, 320);
    assert.strictEqual(hero320.format, 'jpeg');
    const hero1024webp = await sharp(path.join(imagesDir, 'hero-1024px.webp')).metadata();
    assert.strictEqual(hero1024webp.width, 1024);
    assert.strictEqual(hero1024webp.format, 'webp');

    // The original NAME survives (URL contract) but is re-encoded at q80
    const heroOut = await sharp(path.join(imagesDir, 'hero.jpg')).metadata();
    assert.strictEqual(heroOut.width, 1600);
    assert.notDeepStrictEqual(jetpack.read(path.join(imagesDir, 'hero.jpg'), 'buffer'), jetpack.read(path.join(sourceDir, 'hero.jpg'), 'buffer'), 'original re-encoded, not the verbatim copy');
    assert.ok(jetpack.exists(path.join(imagesDir, 'hero.webp')), 'full-size webp twin');
  });

  test('imagemin: small sources UPSCALE so every variant name exists (the no-404 contract)', async () => {
    // logo.png is 200px wide: 640/1024 variants must still exist, enlarged
    const logo640 = await sharp(path.join(imagesDir, 'sub', 'logo-640px.png')).metadata();
    assert.strictEqual(logo640.width, 640);
    assert.strictEqual(logo640.hasAlpha, true, 'alpha survives the png pipeline');
    assert.ok(jetpack.exists(path.join(imagesDir, 'sub', 'logo-1024px.webp')));
  });

  test('imagemin: a picture with its ending in capitals ships under its own name, its sizes too', async () => {
    assert.deepStrictEqual(shippedUpper(), UPPER);
    const meta = await sharp(path.join(imagesDir, 'UPPER-640px.JPG')).metadata();
    assert.strictEqual(meta.width, 640);
    assert.strictEqual(meta.format, 'jpeg');
  });

  test('imagemin: a photo saved lying down with the note that turns it stands upright in every size', async () => {
    const base = mkTmp('omega-imagemin-turned-');
    const turned = path.join(base, 'images');
    await sharp({ create: { width: 1200, height: 800, channels: 3, background: { r: 90, g: 90, b: 200 } } })
      .withMetadata({ orientation: 6 }).jpeg().toFile(path.join(jetpack.dir(turned).path(), 'phone.jpg'));

    await processImages({ imagesDir: turned, cacheDir: path.join(base, 'cache') });

    const sizes = {};
    for (const name of ['phone.jpg', 'phone.webp', 'phone-320px.jpg', 'phone-320px.webp']) {
      const { width, height, orientation } = await sharp(path.join(turned, name)).metadata();
      sizes[name] = { width, height, orientation };
    }
    const [full, phone] = [{ width: 800, height: 1200, orientation: undefined }, { width: 320, height: 480, orientation: undefined }];
    assert.deepStrictEqual(sizes, { 'phone.jpg': full, 'phone.webp': full, 'phone-320px.jpg': phone, 'phone-320px.webp': phone });
  });

  test('imagemin: gif/svg and the favicon dir ship verbatim, byte-identical', () => {
    for (const rel of ['anim.gif', 'icon.svg', path.join('favicon', 'favicon-32x32.png')]) {
      assert.deepStrictEqual(jetpack.read(path.join(imagesDir, rel), 'buffer'), jetpack.read(path.join(sourceDir, rel), 'buffer'), `${rel} untouched`);
    }
    assert.ok(!jetpack.exists(path.join(imagesDir, 'anim-320px.gif')), 'no gif variants');
    assert.ok(!jetpack.exists(path.join(imagesDir, 'favicon', 'favicon-32x32-320px.png')), 'favicon dir exempt');
  });

  test('imagemin: warm rerun serves everything from cache, byte-identical outputs', async () => {
    restage();
    const rerun = await processImages({ imagesDir, cacheDir });

    assert.strictEqual(rerun.processed, 0);
    assert.strictEqual(rerun.fromCache, 3);
    assert.strictEqual(rerun.pruned, 0);
    assert.deepStrictEqual(jetpack.read(path.join(imagesDir, 'hero-320px.jpg'), 'buffer'), firstHero320, 'cache round-trip is byte-identical');
    assert.deepStrictEqual(shippedUpper(), UPPER, 'a cached picture ships under its own name');
  });

  // GitHub saves a cache under a new key alone, so a key without the version would encode every picture at each build
  test('imagemin: the build workflow keeps the cache under the version of the picture format', () => {
    const { FORMAT_VERSION } = require('../../dist/imagemin.js');
    const { scaffoldDefaults } = require('../../dist/scaffold.js');
    const site = mkTmp('omega-imagemin-workflow-');
    scaffoldDefaults({ outputDir: site, logger: { log() {}, warn() {}, error() {} } });
    const { steps } = yaml.load(fs.readFileSync(path.join(site, '.github', 'workflows', 'build.yml'), 'utf8')).jobs.build;
    const { key, 'restore-keys': restoreKeys } = steps.map((step) => step.with || {}).find(({ path: cached }) => String(cached).endsWith('/cache/imagemin'));

    assert.ok(Number.isInteger(FORMAT_VERSION), `the version is ${FORMAT_VERSION}`);
    assert.strictEqual(key, `omega-imagemin-v${FORMAT_VERSION}-\${{ hashFiles('src/assets/images/**') }}`);
    assert.strictEqual(restoreKeys.trim(), `omega-imagemin-v${FORMAT_VERSION}-`);
  });

  test('imagemin: deleted sources prune their cache entries', async () => {
    jetpack.remove(path.join(sourceDir, 'hero.jpg'));
    restage();
    const rerun = await processImages({ imagesDir, cacheDir });

    assert.strictEqual(rerun.fromCache, 2);
    assert.strictEqual(rerun.pruned, 1, 'hero entry pruned');
    assert.strictEqual((jetpack.list(cacheDir) || []).length, 2, 'exactly the live entries remain');
  });

  test('imagemin: an undecodable image warns and ships verbatim: the build never fails', async () => {
    const corruptDir = path.join(path.dirname(imagesDir), 'corrupt-images');
    jetpack.write(path.join(corruptDir, 'broken.png'), 'this is not a png');
    const result = await processImages({ imagesDir: corruptDir, cacheDir: path.join(path.dirname(cacheDir), 'corrupt-cache') });

    assert.strictEqual(result.failed, 1);
    assert.match(result.warnings[0], /^broken\.png: /);
    assert.strictEqual(jetpack.read(path.join(corruptDir, 'broken.png')), 'this is not a png', 'verbatim copy kept');
    assert.ok(!jetpack.exists(path.join(corruptDir, 'broken-320px.png')), 'no half-made variants');
  });

  test('imagemin: a missing images dir is a clean no-op (sites without static images)', async () => {
    const result = await processImages({ imagesDir: path.join(mkTmp('omega-imagemin-'), 'nope'), cacheDir });
    assert.deepStrictEqual({ images: result.images, outputs: result.outputs }, { images: 0, outputs: 0 });
  });

  // ─── buildSite wiring: the imagemin phase over a real build ──────────────────
  test('buildSite: imagemin phase processes the shipped images and reports back', async () => {
    const { buildSite } = require('../../dist/build.js');
    const { resolveStaticDirs } = require('../../dist/static-assets.js');
    const SITE = path.join(__dirname, '..', 'fixtures', 'contract-site');
    const siteData = JSON.parse(fs.readFileSync(path.join(SITE, 'site-data.json'), 'utf8'));

    const base = mkTmp('omega-imagemin-build-');
    const consumerAssets = path.join(base, 'consumer-assets');
    await sharp({ create: { width: 800, height: 600, channels: 3, background: { r: 60, g: 60, b: 200 } } })
      .jpeg().toFile(path.join(jetpack.dir(path.join(consumerAssets, 'images')).path(), 'photo.jpg'));

    const outDir = path.join(base, 'dist');
    const result = await buildSite({
      env: ownEnv({ OMEGA_ENVIRONMENT: 'development' }),
      consumerDir: SITE,
      siteData,
      outDir,
      clientEntry: CLIENT_ENTRY,
      skipPurge: true,
      staticDirs: await resolveStaticDirs({ brandRoot: null, assetsDir: consumerAssets }),
      imagemin: { cacheDir: path.join(base, 'cache') },
    });

    assert.strictEqual(result.imagemin.processed, 1);
    assert.ok(result.timings.imagemin >= 0, 'imagemin phase timed like every other phase');
    const meta = await sharp(path.join(outDir, 'assets', 'images', 'photo-640px.webp')).metadata();
    assert.strictEqual(meta.width, 640);
    assert.strictEqual(meta.format, 'webp');
  });

  test('devImageFallback: missing variants rewrite to the verbatim original; real files untouched', () => {
    const outDir = mkTmp('omega-devfallback-');
    jetpack.write(path.join(outDir, 'assets', 'images', 'hero.jpg'), 'jpg-bytes');
    jetpack.write(path.join(outDir, 'assets', 'images', 'real.webp'), 'webp-bytes');
    const middleware = devImageFallback(outDir);

    // Size suffix strips; .webp variants walk back to the source extension
    assert.strictEqual(rewrite(middleware, '/assets/images/hero-640px.jpg'), '/assets/images/hero.jpg');
    assert.strictEqual(rewrite(middleware, '/assets/images/hero-320px.webp'), '/assets/images/hero.jpg');
    assert.strictEqual(rewrite(middleware, '/assets/images/hero.webp?cb=123'), '/assets/images/hero.jpg');

    // A source with its ending in capitals is found too: the address has to be a file, however this disk reads capitals
    jetpack.write(path.join(outDir, 'assets', 'images', 'IMG_2.JPG'), 'jpg-bytes');
    const served = rewrite(middleware, '/assets/images/IMG_2-320px.webp');
    assert.ok(fs.existsSync(path.join(outDir, served)), served);

    // A % that begins no code is a character of the name, never a crash of the dev server
    jetpack.write(path.join(outDir, 'assets', 'images', '100%.jpg'), 'jpg-bytes');
    assert.strictEqual(rewrite(middleware, '/assets/images/100%.jpg'), '/assets/images/100%.jpg');

    // Files that exist (or aren't images) pass through untouched
    assert.strictEqual(rewrite(middleware, '/assets/images/real.webp'), '/assets/images/real.webp');
    assert.strictEqual(rewrite(middleware, '/assets/js/main.js'), '/assets/js/main.js');
    assert.strictEqual(rewrite(middleware, '/assets/images/missing-640px.png'), '/assets/images/missing-640px.png');

    // Traversal attempts never resolve outside the out dir
    assert.strictEqual(rewrite(middleware, '/assets/images/../../../../etc/passwd-640px.png'), '/assets/images/../../../../etc/passwd-640px.png');
  });
});
