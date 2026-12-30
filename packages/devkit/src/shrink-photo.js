/**
 * A photo made light: the one size, quality and encoder of every photo omega
 * saves. A commit, a post and the sizes a website's build makes all take them
 * from here. It needs `sharp`, so a host that requires this module declares it.
 */
const { WIDTHS } = require('./post-picture.js');

// The widest photo of omega's own pages, sharp on a laptop screen of double density
const MAX_SIDE = 2048;
const QUALITY = 80;
// Up to this weight a photo is light already, and no commit starts omega for it
const LIGHT_BYTES = 200_000;
// Half as heavy or it stays: saving a light one again costs quality, and one shrunk before never gets there
const MAX_SHARE = 0.5;

// What is a photo, by the format its bytes have, and the ending it is saved as
const ENDINGS = { jpeg: '.jpg', webp: '.webp' };

/**
 * Set how a picture is saved. The note that says which side is up goes with
 * the rest of its data, so the picture is turned here.
 * @param {import('sharp').Sharp} pipeline
 * @param {string} ending - `.png`, `.webp`, or any other for a JPEG, in small letters
 * @returns {import('sharp').Sharp}
 */
function encode(pipeline, ending) {
  const upright = pipeline.autoOrient();
  if (ending === '.png') return upright.png({ quality: QUALITY });
  if (ending === '.webp') return upright.webp({ quality: QUALITY });
  return upright.jpeg({ quality: QUALITY, progressive: true, mozjpeg: true });
}

/**
 * Shrink a photo to MAX_SIDE at QUALITY. What is no photo comes back as it is: a
 * PNG, one with see-through parts, one that moves. So does a photo that is light
 * already, and one that would not end half as heavy.
 * @param {Buffer} bytes - The picture's file.
 * @param {object} [options]
 * @param {boolean} [options.toJpeg] - Make a JPEG of any picture, white behind its see-through parts.
 * @returns {Promise<{ bytes: Buffer, width: number, height: number, isShrunk: boolean }>} The size is the one a person sees.
 * @throws {Error} For bytes that are no picture.
 */
async function shrinkPhoto(bytes, { toJpeg = false } = {}) {
  // A heavy native library, loaded for a photo alone. With no cache a picture's pixels are freed at once
  const sharp = require('sharp');
  sharp.cache(false);

  const { format, pages = 1, hasAlpha, autoOrient: { width, height } } = await sharp(bytes).metadata();
  const asItIs = { bytes, width, height, isShrunk: false };
  const longSide = Math.max(width, height);
  const isPhoto = Boolean(ENDINGS[format]) && pages === 1 && !hasAlpha;
  if (!toJpeg && (!isPhoto || (bytes.length <= LIGHT_BYTES && longSide <= MAX_SIDE))) return asItIs;

  // Never narrower than the largest size a build makes of it
  const scaled = Math.round(width * Math.min(1, MAX_SIDE / longSide));
  const photo = sharp(bytes).resize({ width: Math.max(scaled, Math.min(width, WIDTHS.at(-1))) });
  if (toJpeg) photo.flatten({ background: '#ffffff' });

  const { data, info } = await encode(photo, toJpeg ? '.jpg' : ENDINGS[format]).toBuffer({ resolveWithObject: true });
  if (!toJpeg && data.length > bytes.length * MAX_SHARE) return asItIs;
  return { bytes: data, width: info.width, height: info.height, isShrunk: true };
}

module.exports = { MAX_SIDE, QUALITY, LIGHT_BYTES, encode, shrinkPhoto };
