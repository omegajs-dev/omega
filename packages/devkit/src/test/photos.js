/**
 * makePhoto(width, height, grain) and readPicture(bytes): the photo a suite makes for itself, and what
 * a picture is by its own bytes. They need `sharp`, so they stand outside the test door: every
 * framework ships the door's files, and the extension has no `sharp` in a brand.
 */
const sharp = require('sharp');

/**
 * A photo of this many pixels as a camera saves one, still to be saved in a format. The noise is its
 * grain, so it weighs what a photo does: a flat one is light at any size.
 * @param {number} width
 * @param {number} height
 * @param {number} [grain] - How strong the noise is
 * @returns {import('sharp').Sharp}
 */
function makePhoto(width, height, grain = 20) {
  return sharp({ create: { width, height, channels: 3, noise: { type: 'gaussian', mean: 128, sigma: grain } } });
}

/**
 * What a picture is.
 * @param {Buffer} bytes - The picture's file
 * @returns {Promise<{ format: string, width: number, height: number, orientation: number|undefined }>} `orientation` is the
 *   note that says which side is up, undefined with none
 */
async function readPicture(bytes) {
  const { format, width, height, orientation } = await sharp(bytes).metadata();
  return { format, width, height, orientation };
}

module.exports = { makePhoto, readPicture };
