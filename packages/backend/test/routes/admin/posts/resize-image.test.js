/**
 * Test: routes/admin/post/images.resizeImage, the in-place image resize of
 * the admin/post route.
 *
 * Contract:
 *   - Images with both dimensions <= IMAGE_MAX_DIMENSION pass through untouched.
 *   - Images with either dimension > IMAGE_MAX_DIMENSION are resized in place,
 *     preserving aspect ratio, with the long edge clamped to IMAGE_MAX_DIMENSION.
 *   - Resize re-encodes as JPEG at IMAGE_JPEG_QUALITY (lossy is expected).
 *   - The file at the original path is overwritten with the resized bytes.
 */
const path = require('path');
const jetpack = require('fs-jetpack');
const sharp = require('sharp');

const images = require('../../../../dist/omega/routes/admin/post/images.js');
const assert = require('node:assert/strict');
const { describe, test, mkTmp } = require('@omega.js/backend/test');

const { resizeImage, IMAGE_MAX_DIMENSION, IMAGE_JPEG_QUALITY } = images;

// Generate a synthetic JPEG of the given dimensions and write it to a tmp path.
// Returns the absolute path on disk.
async function makeJpeg(width, height) {
  const filepath = path.join(mkTmp('backend-test-resize-'), `${width}x${height}.jpg`);
  const buffer = await sharp({
    create: {
      width: width,
      height: height,
      channels: 3,
      background: { r: 128, g: 128, b: 128 },
    },
  })
    .jpeg({ quality: 90 })
    .toBuffer();

  jetpack.write(filepath, buffer);
  return filepath;
}

// Minimal ctx stub — resizeImage only uses omega.require + log.
function makeAssistant() {
  return {
    log: () => {},
    omega: {
      require: (mod) => require(mod),
    },
  };
}

describe('routes/admin/post/images.resizeImage', () => {
  // ─── Constants exposed ───
  test('exports-constants', async () => {
    assert.strictEqual(IMAGE_MAX_DIMENSION, 2048, 'IMAGE_MAX_DIMENSION should be 2048');
    assert.strictEqual(IMAGE_JPEG_QUALITY, 80, 'IMAGE_JPEG_QUALITY should be 80');
    assert.strictEqual(typeof resizeImage, 'function', 'resizeImage should be exported as a function');
  });

  // ─── Pass-through: image already within bounds ───
  test('small-image-passes-through-untouched', async () => {
    const filepath = await makeJpeg(800, 600);
    const sizeBefore = jetpack.inspect(filepath).size;

    const result = await resizeImage(makeAssistant(), filepath);

    assert.strictEqual(result.resized, false, 'Small image should not be resized');
    assert.strictEqual(result.width, 800, 'Width should be reported as-is');
    assert.strictEqual(result.height, 600, 'Height should be reported as-is');

    const sizeAfter = jetpack.inspect(filepath).size;
    assert.strictEqual(sizeAfter, sizeBefore, 'File on disk should be byte-identical (no re-encode)');

    jetpack.remove(filepath);
  });

  test('image-exactly-at-max-passes-through', async () => {
    const filepath = await makeJpeg(IMAGE_MAX_DIMENSION, 1000);

    const result = await resizeImage(makeAssistant(), filepath);

    assert.strictEqual(result.resized, false, 'Image exactly at the limit should not be resized');
    assert.strictEqual(result.width, IMAGE_MAX_DIMENSION, 'Width unchanged');

    jetpack.remove(filepath);
  });

  // ─── Resize: landscape (width > height) ───
  test('landscape-oversized-is-resized-to-max-width', async () => {
    // 8000x4000 landscape → long edge is width → clamp to 2048, height scales to 1024
    const filepath = await makeJpeg(8000, 4000);

    const result = await resizeImage(makeAssistant(), filepath);

    assert.strictEqual(result.resized, true, 'Oversized landscape should be resized');
    assert.strictEqual(result.width, IMAGE_MAX_DIMENSION, 'Width clamped to IMAGE_MAX_DIMENSION');
    assert.strictEqual(result.height, IMAGE_MAX_DIMENSION / 2, 'Height scaled proportionally');

    const meta = await sharp(filepath).metadata();
    assert.strictEqual(meta.width, IMAGE_MAX_DIMENSION, 'On-disk width matches reported width');
    assert.strictEqual(meta.height, IMAGE_MAX_DIMENSION / 2, 'On-disk height matches reported height');
    assert.strictEqual(meta.format, 'jpeg', 'On-disk format is JPEG');

    jetpack.remove(filepath);
  });

  // ─── Resize: portrait (height > width) ───
  test('portrait-oversized-is-resized-to-max-height', async () => {
    // 4000x8000 portrait → long edge is height → clamp to 2048, width scales to 1024
    const filepath = await makeJpeg(4000, 8000);

    const result = await resizeImage(makeAssistant(), filepath);

    assert.strictEqual(result.resized, true, 'Oversized portrait should be resized');
    assert.strictEqual(result.width, IMAGE_MAX_DIMENSION / 2, 'Width scaled proportionally');
    assert.strictEqual(result.height, IMAGE_MAX_DIMENSION, 'Height clamped to IMAGE_MAX_DIMENSION');

    jetpack.remove(filepath);
  });

  // ─── Resize: huge image (the bug we are guarding against) ───
  test('huge-image-is-resized-down', async () => {
    // 16384x10576: the actual size from post-1779087609.
    const filepath = await makeJpeg(16384, 10576);
    const sizeBefore = jetpack.inspect(filepath).size;

    const result = await resizeImage(makeAssistant(), filepath);

    assert.strictEqual(result.resized, true, 'Huge image should be resized');
    assert.strictEqual(result.width, IMAGE_MAX_DIMENSION, 'Long edge clamped to IMAGE_MAX_DIMENSION');
    // 16384:10576 ratio → height = 2048 * (10576/16384) = 1322
    assert.ok(result.height >= (1321), 'Height scaled proportionally (within rounding)');
    assert.ok(result.height <= (1323), 'Height scaled proportionally (within rounding)');

    const sizeAfter = jetpack.inspect(filepath).size;
    assert.ok(sizeAfter < sizeBefore, 'Resized file on disk should be smaller than original');

    jetpack.remove(filepath);
  });

  // ─── Square images ───
  test('square-oversized-is-resized-to-square', async () => {
    const filepath = await makeJpeg(8000, 8000);

    const result = await resizeImage(makeAssistant(), filepath);

    assert.strictEqual(result.resized, true, 'Oversized square should be resized');
    assert.strictEqual(result.width, IMAGE_MAX_DIMENSION, 'Width clamped');
    assert.strictEqual(result.height, IMAGE_MAX_DIMENSION, 'Height clamped');

    jetpack.remove(filepath);
  });
});
