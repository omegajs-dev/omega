/**
 * brand-image: the one lookup order every target's build takes its brand image
 * by (its own file, then the brand's or its company's brandmark, then the framework default),
 * and the three makers (brand-image-raster, favicon-set) that turn the
 * brandmark into a build's files. Real files
 * and the real image libraries throughout: the makers' output is read back with
 * sharp, pixel by pixel where the shape of the image is the promise.
 */
const assert = require('node:assert/strict');
const { describe, test, writeTree } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');
const sharp = require('sharp');

const { resolveBrandImage, squareSvg } = require('@omega.js/devkit/brand-image');
const { makeSocialSquare, rasterizeBrandmark } = require('@omega.js/devkit/brand-image-raster');
const { makeFaviconSet } = require('@omega.js/devkit/favicon-set');

// Where a site serves the favicon set's webmanifest: its icon paths resolve against this URL.
const MANIFEST_URL = 'https://fixture.test/assets/images/favicon/site.webmanifest';

// A red disc that never reaches the corners of its box: a clear corner proves a clear ground.
const DISC_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><circle cx="50" cy="50" r="40" fill="#ff0000"/></svg>';
// A red square filling its whole box: a white corner can only be the padding.
const FULL_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="#ff0000"/></svg>';

/** A scratch folder holding the given relative files. */
function scratch(files = {}) {
  return writeTree(files, 'omega-brand-image-');
}

/** The RGBA pixel at (x, y) of an image file, with its size. */
async function pixelAt(file, x, y) {
  const { data, info } = await sharp(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const at = (y * info.width + x) * 4;
  return { r: data[at], g: data[at + 1], b: data[at + 2], a: data[at + 3], width: info.width, height: info.height };
}

/** Every file under a folder, absolute, sorted. */
function filesUnder(dir) {
  return fs.readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name))
    .sort();
}

describe('brand-image', () => {
  // ─── The lookup order ───
  test('resolveBrandImage: the first own candidate on disk wins over the brandmark and the default', () => {
    const target = scratch({ 'config/icon.png': 'own', 'fallback/icon.png': 'default' });
    const brandRoot = scratch({ 'assets/logo/brandmark.svg': DISC_SVG });
    const own = [path.join(target, 'config', 'icon.svg'), path.join(target, 'config', 'icon.png')];

    const found = resolveBrandImage({ own, brandRoot, fallback: path.join(target, 'fallback', 'icon.png') });

    assert.deepStrictEqual(found, { path: path.join(target, 'config', 'icon.png'), level: 'target', brandmark: false });
  });

  test('resolveBrandImage: with no own file on disk, the brand\'s brandmark wins over the default', () => {
    const target = scratch({ 'fallback/icon.png': 'default' });
    const brandRoot = scratch({ 'assets/logo/brandmark.svg': DISC_SVG });

    const found = resolveBrandImage({ own: [path.join(target, 'config', 'icon.png')], brandRoot, fallback: path.join(target, 'fallback', 'icon.png') });

    assert.deepStrictEqual(found, { path: path.join(brandRoot, 'assets', 'logo', 'brandmark.svg'), level: 'brand', brandmark: true });
  });

  test('resolveBrandImage: with none at the brand, the company\'s brandmark wins over the default', () => {
    const fallback = path.join(scratch({ 'icon.png': 'default' }), 'icon.png');
    const brandRoot = scratch({ 'config/omega.json5': '{}' });
    const companyRoot = scratch({ 'assets/logo/brandmark.svg': DISC_SVG });

    assert.deepStrictEqual(
      resolveBrandImage({ own: [path.join(brandRoot, 'icon.png')], brandRoot, companyRoot, fallback }),
      { path: path.join(companyRoot, 'assets', 'logo', 'brandmark.svg'), level: 'company', brandmark: true },
    );
  });

  test('resolveBrandImage: the default answers for a brand with no brandmark and for no brand root at all', () => {
    const target = scratch({ 'fallback/icon.png': 'default' });
    const fallback = path.join(target, 'fallback', 'icon.png');
    const own = [path.join(target, 'config', 'icon.png')];
    const answer = { path: fallback, level: 'framework', brandmark: false };

    assert.deepStrictEqual(resolveBrandImage({ own, brandRoot: scratch({ 'config/omega.json5': '{}' }), companyRoot: null, fallback }), answer, 'a brand with no brandmark');
    assert.deepStrictEqual(resolveBrandImage({ own, brandRoot: null, fallback }), answer, 'a framework used on its own');
  });

  test('resolveBrandImage: no own file, no brandmark and no default answers nothing', () => {
    const target = scratch();

    assert.deepStrictEqual(resolveBrandImage({ own: [path.join(target, 'config', 'icon.png')], brandRoot: null, fallback: null }), { path: null, level: null, brandmark: false });
  });

  test('squareSvg: a mark wider than tall comes back as a square SVG with the whole mark inside it', async () => {
    const wide = '<svg xmlns="http://www.w3.org/2000/svg" width="150" height="100" viewBox="0 0 150 100"><rect width="150" height="100" fill="#ff0000"/></svg>';
    const file = path.join(scratch({ 'square.svg': squareSvg(wide, 300) }), 'square.svg');

    const top = await pixelAt(file, 150, 10);
    assert.deepStrictEqual([top.width, top.height], [300, 300], 'a square at the asked side');
    assert.strictEqual(top.a, 0, 'the band above the mark is clear');
    assert.strictEqual((await pixelAt(file, 150, 290)).a, 0, 'the band below the mark is clear');
    for (const [x, edge] of [[1, 'left'], [298, 'right'], [150, 'middle']]) {
      const pixel = await pixelAt(file, x, 150);
      assert.deepStrictEqual([pixel.r, pixel.g, pixel.b, pixel.a], [255, 0, 0, 255], `the mark reaches the ${edge}`);
    }
  });

  // ─── The makers ───
  test('makeFaviconSet: five square PNGs, a multi-size favicon.ico and a webmanifest, drawn from the source', async () => {
    const source = path.join(scratch({ 'brandmark.svg': DISC_SVG }), 'brandmark.svg');
    const outDir = path.join(scratch(), 'favicon');

    const written = await makeFaviconSet({ source, outDir, name: 'Fixture Brand' });

    // The answer is the set on disk, nothing more and nothing less
    const onDisk = filesUnder(outDir);
    assert.deepStrictEqual(written.map((file) => path.resolve(outDir, file)).sort(), onDisk);
    assert.strictEqual(onDisk.length, 7, 'five PNGs, favicon.ico and site.webmanifest');

    const pngs = onDisk.filter((file) => file.endsWith('.png'));
    const sizes = [];
    for (const png of pngs) {
      const meta = await sharp(png).metadata();
      assert.strictEqual(meta.format, 'png', `${path.basename(png)} is a PNG`);
      assert.strictEqual(meta.width, meta.height, `${path.basename(png)} is square`);
      sizes.push(meta.width);
      const centre = await pixelAt(png, Math.floor(meta.width / 2), Math.floor(meta.height / 2));
      assert.deepStrictEqual([centre.r, centre.g, centre.b, centre.a], [255, 0, 0, 255], `${path.basename(png)} draws the brandmark`);
    }
    assert.deepStrictEqual(sizes.sort((a, b) => a - b), [16, 32, 180, 192, 512], 'the browser, apple-touch and android sizes');

    // An ICO header, then one directory entry per size; a width byte of 0 means 256
    const ico = fs.readFileSync(path.join(outDir, 'favicon.ico'));
    assert.deepStrictEqual([...ico.subarray(0, 4)], [0, 0, 1, 0], 'the ICO magic');
    const icoWidths = Array.from({ length: ico.readUInt16LE(4) }, (_, index) => ico[6 + index * 16] || 256);
    assert.ok(icoWidths.includes(16) && icoWidths.includes(32), `the ico carries 16 and 32 (has ${icoWidths})`);

    const manifest = JSON.parse(fs.readFileSync(path.join(outDir, 'site.webmanifest'), 'utf8'));
    assert.strictEqual(manifest.name, 'Fixture Brand');
    assert.strictEqual(manifest.short_name, 'Fixture Brand');
    assert.ok(manifest.icons.length > 0, 'the manifest names its icons');
    // The set is served from the manifest's own folder, so each src must name a file in it
    for (const icon of manifest.icons) {
      const sitePath = new URL(icon.src, MANIFEST_URL).pathname;
      const file = path.join(outDir, path.posix.relative('/assets/images/favicon', sitePath));
      assert.ok(onDisk.includes(file), `manifest icon ${icon.src} (served at ${sitePath}) is in the set`);
    }
  });

  test('makeSocialSquare: the brandmark padded on white, at the asked size', async () => {
    const source = path.join(scratch({ 'brandmark.svg': FULL_SVG }), 'brandmark.svg');
    const outFile = path.join(scratch(), 'social', 'social.png');

    await makeSocialSquare({ source, outFile, size: 300 });

    const corner = await pixelAt(outFile, 2, 2);
    assert.deepStrictEqual([corner.width, corner.height], [300, 300], 'a square at the asked size');
    assert.deepStrictEqual([corner.r, corner.g, corner.b, corner.a], [255, 255, 255, 255], 'a full-bleed mark still leaves a white margin');
    const centre = await pixelAt(outFile, 150, 150);
    assert.deepStrictEqual([centre.r, centre.g, centre.b, centre.a], [255, 0, 0, 255], 'the mark sits in the middle');
  });

  test('rasterizeBrandmark: the brandmark as a square PNG on a clear ground, at the asked size', async () => {
    const source = path.join(scratch({ 'brandmark.svg': DISC_SVG }), 'brandmark.svg');
    const outFile = path.join(scratch(), 'brand', 'brandmark.png');

    await rasterizeBrandmark({ source, outFile, size: 128 });

    assert.strictEqual((await sharp(outFile).metadata()).format, 'png');
    const corner = await pixelAt(outFile, 1, 1);
    assert.deepStrictEqual([corner.width, corner.height], [128, 128], 'a square at the asked size');
    assert.strictEqual(corner.a, 0, 'the ground is clear');
    const centre = await pixelAt(outFile, 64, 64);
    assert.deepStrictEqual([centre.r, centre.g, centre.b, centre.a], [255, 0, 0, 255], 'the mark is drawn');
  });
});
