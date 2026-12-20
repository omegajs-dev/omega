/**
 * The brand image: one lookup order every target type shares (the target's own
 * file, then `assets/logo/brandmark.svg` at the brand or its company, then the
 * framework default). A target type declares only its own candidates and its
 * default. The makers live beside it, split by the image library each needs.
 */
const jetpack = require('fs-jetpack');
const { BRANDMARK_SOURCE, levelFile } = require('@omega.js/config');

/**
 * Resolve a target's brand image through the one order. `brandmark` says the answer
 * is the vector mark, which a build squares or rasterizes, never a ready image.
 *
 * @param {object} options
 * @param {string[]} [options.own] - The target's own candidate paths, in order.
 * @param {string|null} [options.brandRoot] - The brand folder, null for a framework used alone.
 * @param {string|null} [options.companyRoot] - The company tree, as levelFile takes it.
 * @param {string|null} [options.fallback] - The framework default, null where the type has none.
 * @param {object} [options.env] - The env object that names the machine home (default `process.env`).
 * @returns {{ path: string|null, level: 'target'|'brand'|'company'|'framework'|null, brandmark: boolean }}
 */
function resolveBrandImage({ own = [], brandRoot = null, companyRoot, fallback = null, env = process.env }) {
  const ownFile = own.find((candidate) => jetpack.exists(candidate) === 'file');
  if (ownFile) {
    return { path: ownFile, level: 'target', brandmark: false };
  }

  const shared = levelFile(BRANDMARK_SOURCE, { brandRoot, companyRoot, env });
  if (shared) {
    return { ...shared, brandmark: true };
  }

  return { path: fallback, level: fallback ? 'framework' : null, brandmark: false };
}

/**
 * Wrap an SVG in a square canvas that contains it whole on a clear ground, so a
 * mark that is not square still makes square images. Text in, text out.
 *
 * @param {string|Buffer} svg - The SVG source.
 * @param {number} side - The square's side, in pixels.
 * @returns {string} the square SVG.
 */
function squareSvg(svg, side) {
  const href = `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${side}" height="${side}"><image width="${side}" height="${side}" href="${href}"/></svg>`;
}

module.exports = { resolveBrandImage, squareSvg };
