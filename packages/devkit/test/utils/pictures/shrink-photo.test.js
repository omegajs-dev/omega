/**
 * shrink-photo: the one function a commit, a post and the website's build make a photo
 * light by. Real pictures throughout, with the grain a photo has.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');
const { makePhoto, readPicture } = require('@omega.js/devkit/test/photos');
const sharp = require('sharp');

const { shrinkPhoto } = require('@omega.js/devkit/shrink-photo');

/** The two pictures a moving one is made of. */
const frames = () => Promise.all([1, 2].map(() => makePhoto(600, 450).png().toBuffer()));

/** Assert that a picture came back as it went in, byte for byte. */
async function assertKept(bytes, what) {
  const answer = await shrinkPhoto(bytes);
  assert.strictEqual(answer.isShrunk, false, what);
  assert.ok(answer.bytes.equals(bytes), `${what}: the bytes changed`);
}

describe('shrinkPhoto', () => {
  for (const [label, [width, height], [toWidth, toHeight]] of [
    ['lying', [4000, 3000], [2048, 1536]],
    ['standing', [3000, 4000], [1536, 2048]],
  ]) {
    test(`a ${label} JPEG of ${width} by ${height} becomes ${toWidth} by ${toHeight}, half as heavy or less`, async () => {
      const bytes = await makePhoto(width, height).jpeg({ quality: 95 }).toBuffer();

      const small = await shrinkPhoto(bytes);

      assert.deepStrictEqual({ width: small.width, height: small.height, isShrunk: small.isShrunk }, { width: toWidth, height: toHeight, isShrunk: true });
      assert.deepStrictEqual(await readPicture(small.bytes), { format: 'jpeg', width: toWidth, height: toHeight, orientation: undefined });
      assert.ok(small.bytes.length <= bytes.length / 2, `${bytes.length} bytes became ${small.bytes.length}`);
    });
  }

  // 2048 on the long side alone would leave it 328 wide, and a build would blow its 640 and 1024 up from that
  test('a tall JPEG of 1440 by 9000 keeps 1024 pixels of width', async () => {
    const small = await shrinkPhoto(await makePhoto(1440, 9000).jpeg({ quality: 95 }).toBuffer());

    assert.deepStrictEqual(await readPicture(small.bytes), { format: 'jpeg', width: 1024, height: 6400, orientation: undefined });
  });

  test('a JPEG of 1600 by 1200 at the best quality keeps its size in pixels and weighs half or less', async () => {
    const bytes = await makePhoto(1600, 1200).jpeg({ quality: 100 }).toBuffer();

    const small = await shrinkPhoto(bytes);

    assert.deepStrictEqual({ width: small.width, height: small.height, isShrunk: small.isShrunk }, { width: 1600, height: 1200, isShrunk: true });
    assert.ok(small.bytes.length <= bytes.length / 2, `${bytes.length} bytes became ${small.bytes.length}`);
  });

  for (const format of ['jpeg', 'webp']) {
    test(`a ${format} that was shrunk once comes back byte for byte`, async () => {
      const once = await shrinkPhoto(await makePhoto(4000, 3000).toFormat(format, { quality: 95 }).toBuffer());
      assert.strictEqual(once.isShrunk, true);
      // A lighter one is left alone for its weight, whatever a second time would save
      assert.ok(once.bytes.length > 200_000, `${once.bytes.length} bytes prove nothing here`);

      await assertKept(once.bytes, 'the second time');
    });
  }

  // At quality 84 a second save at 80 takes a third off
  test('a JPEG that would lose only a third of its weight stays as it is', async () => {
    await assertKept(await makePhoto(1600, 1200).jpeg({ quality: 84 }).toBuffer(), 'a third lighter');
  });

  // Saved again it would weigh a twentieth
  test('a JPEG of 150 kB and 1200 pixels stays as it is', async () => {
    const bytes = await makePhoto(1200, 900, 2.2).jpeg({ quality: 95 }).toBuffer();
    assert.ok(bytes.length > 100_000 && bytes.length <= 200_000, `${bytes.length} bytes`);

    await assertKept(bytes, 'a light photo');
  });

  test('a JPEG under 200 kB that is larger than 2048 pixels is made smaller all the same', async () => {
    const bytes = await sharp({ create: { width: 8000, height: 4000, channels: 3, background: { r: 128, g: 128, b: 128 } } }).jpeg().toBuffer();
    assert.ok(bytes.length <= 200_000, `${bytes.length} bytes`);

    const small = await shrinkPhoto(bytes);

    assert.deepStrictEqual({ width: small.width, height: small.height, isShrunk: small.isShrunk }, { width: 2048, height: 1024, isShrunk: true });
  });

  test('a JPEG saved lying down with the note that turns it stands upright, and no note is left', async () => {
    const bytes = await makePhoto(4000, 3000).withMetadata({ orientation: 6 }).jpeg({ quality: 95 }).toBuffer();

    const small = await shrinkPhoto(bytes);

    assert.deepStrictEqual({ width: small.width, height: small.height }, { width: 1536, height: 2048 });
    assert.deepStrictEqual(await readPicture(small.bytes), { format: 'jpeg', width: 1536, height: 2048, orientation: undefined });
  });

  // Each weighs far over 200 kB, so its weight is not what keeps it
  for (const [what, make] of Object.entries({
    'a PNG': () => makePhoto(1200, 900).png().toBuffer(),
    'a WebP with see-through parts': () => makePhoto(1200, 900).ensureAlpha(0.5).webp({ quality: 100 }).toBuffer(),
    'a moving WebP': async () => sharp(await frames(), { join: { animated: true } }).webp({ quality: 100 }).toBuffer(),
    'a GIF': async () => sharp(await frames(), { join: { animated: true } }).gif({ effort: 1 }).toBuffer(),
  })) {
    test(`${what} stays as it is`, async () => {
      const bytes = await make();
      assert.ok(bytes.length > 200_000, `${bytes.length} bytes`);

      await assertKept(bytes, what);
    });
  }

  test('a post\'s PNG with see-through parts becomes a JPEG with white behind them, however light it was', async () => {
    const bytes = await sharp({ create: { width: 640, height: 480, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer();
    assert.ok(bytes.length < 10_000, `${bytes.length} bytes`);

    const made = await shrinkPhoto(bytes, { toJpeg: true });

    assert.deepStrictEqual(await readPicture(made.bytes), { format: 'jpeg', width: 640, height: 480, orientation: undefined });
    const { channels } = await sharp(made.bytes).stats();
    assert.deepStrictEqual(channels.map(({ min }) => min >= 250), [true, true, true], 'the see-through part is not white');
  });

  test('a post\'s WebP becomes a JPEG of 2048 pixels at most', async () => {
    const made = await shrinkPhoto(await makePhoto(3000, 2000).webp().toBuffer(), { toJpeg: true });

    assert.deepStrictEqual(await readPicture(made.bytes), { format: 'jpeg', width: 2048, height: 1365, orientation: undefined });
  });

  test('bytes that are no picture throw', async () => {
    await assert.rejects(shrinkPhoto(Buffer.from('this is no picture')));
  });
});
