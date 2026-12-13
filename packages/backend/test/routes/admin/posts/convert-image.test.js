/**
 * Test: routes/admin/post/images.convertToJpeg + applyImageCDNParams, the
 * non-JPG ingest conversion and CDN pre-scale params of the admin/post route.
 *
 * Contract:
 *   - png/webp become progressive JPEG at IMAGE_JPEG_QUALITY in place (path,
 *     filename and ext become .jpg; the original is removed), alpha on white.
 *   - applyImageCDNParams adds w/q params for Unsplash and w/auto for Pexels,
 *     keeping params already present, and leaves other hosts untouched.
 */
const path = require('path');
const jetpack = require('fs-jetpack');
const sharp = require('sharp');

const images = require('../../../../dist/omega/routes/admin/post/images.js');
const assert = require('node:assert/strict');
const { describe, test, mkTmp } = require('@omega.js/backend/test');

const { convertToJpeg, applyImageCDNParams, IMAGE_MAX_DIMENSION } = images;

// Generate a synthetic image of the given format and write it to a tmp path.
async function makeImage(format, options) {
  const filepath = path.join(mkTmp('backend-test-convert-'), `image.${format}`);
  const buffer = await sharp({
    create: {
      width: 640,
      height: 480,
      channels: options?.alpha ? 4 : 3,
      background: options?.alpha
        ? { r: 200, g: 50, b: 50, alpha: 0.5 }
        : { r: 200, g: 50, b: 50 },
    },
  })[format]()
    .toBuffer();

  jetpack.write(filepath, buffer);
  return filepath;
}

// Minimal ctx stub — convertToJpeg only uses omega.require + log.
function makeAssistant() {
  return {
    log: () => {},
    omega: {
      require: (mod) => require(mod),
    },
  };
}

describe('routes/admin/post/images.convertToJpeg + applyImageCDNParams', () => {
  // ─── convertToJpeg ───
  test('png-converts-to-jpg', async () => {
    const filepath = await makeImage('png');
    const result = { path: filepath, filename: path.basename(filepath), ext: '.png' };

    await convertToJpeg(makeAssistant(), result);

    assert.strictEqual(result.ext, '.jpg', 'ext should become .jpg');
    assert.ok(result.path.endsWith('.jpg'), 'path should end with .jpg');
    assert.ok(result.filename.endsWith('.jpg'), 'filename should end with .jpg');
    assert.ok(jetpack.exists(result.path), 'converted file should exist');
    assert.strictEqual(jetpack.exists(filepath), false, 'original .png should be removed');

    const meta = await sharp(result.path).metadata();
    assert.strictEqual(meta.format, 'jpeg', 'on-disk format should be JPEG');
    assert.strictEqual(meta.width, 640, 'dimensions should be preserved');

    jetpack.remove(result.path);
  });

  test('webp-converts-to-jpg', async () => {
    const filepath = await makeImage('webp');
    const result = { path: filepath, filename: path.basename(filepath), ext: '.webp' };

    await convertToJpeg(makeAssistant(), result);

    assert.strictEqual(result.ext, '.jpg', 'ext should become .jpg');
    const meta = await sharp(result.path).metadata();
    assert.strictEqual(meta.format, 'jpeg', 'on-disk format should be JPEG');
    assert.strictEqual(jetpack.exists(filepath), false, 'original .webp should be removed');

    jetpack.remove(result.path);
  });

  test('alpha-png-flattens-onto-white', async () => {
    const filepath = await makeImage('png', { alpha: true });
    const result = { path: filepath, filename: path.basename(filepath), ext: '.png' };

    await convertToJpeg(makeAssistant(), result);

    const meta = await sharp(result.path).metadata();
    assert.strictEqual(meta.format, 'jpeg', 'on-disk format should be JPEG');
    assert.strictEqual(meta.channels, 3, 'alpha channel should be gone');

    // 50%-alpha red over white ≈ light red, so the green/blue channels must be
    // well above 0 (a black flatten would leave them near 25).
    const { channels } = await sharp(result.path).stats();
    assert.ok(channels[1].mean > 100, `green mean should reflect a white flatten (got ${Math.round(channels[1].mean)})`);

    jetpack.remove(result.path);
  });

  // ─── applyImageCDNParams ───
  test('unsplash-gets-w-and-q-params', async () => {
    const out = new URL(applyImageCDNParams('https://images.unsplash.com/photo-123'));
    assert.strictEqual(out.searchParams.get('w'), String(IMAGE_MAX_DIMENSION), 'w param should be the max dimension');
    assert.ok(out.searchParams.get('q'), 'q param should be set');
  });

  test('pexels-gets-w-and-auto-params', async () => {
    const out = new URL(applyImageCDNParams('https://images.pexels.com/photos/416405/pexels-photo-416405.jpeg'));
    assert.strictEqual(out.searchParams.get('w'), String(IMAGE_MAX_DIMENSION), 'w param should be the max dimension');
    assert.strictEqual(out.searchParams.get('auto'), 'compress', 'auto=compress should be set');
  });

  test('existing-params-are-not-clobbered', async () => {
    const out = new URL(applyImageCDNParams('https://images.pexels.com/photos/1/a.jpeg?w=800'));
    assert.strictEqual(out.searchParams.get('w'), '800', 'an existing w param should be preserved');
  });

  test('other-hosts-untouched', async () => {
    const src = 'https://cdn.pixabay.com/photo/2024/01/01/example.jpg';
    assert.strictEqual(applyImageCDNParams(src), src, 'hosts without CDN param support should pass through unchanged');
  });
});
