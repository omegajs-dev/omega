/**
 * Font loader for wordmark/combomark generation — resolves `brand.font`
 * (a font filename without extension, e.g. `Inter-Bold`) to a parsed
 * opentype.js Font.
 *
 * Search order: `assets/fonts/` at the strongest level holding the font
 * (the brand's own, else its company tree's), then the system font
 * directories. No font is packaged and there is no default: the brand (or
 * its company) owns the font choice, since a licensed font cannot ship.
 */
const { join } = require('node:path');
const { homedir } = require('node:os');
const jetpack = require('fs-jetpack');
const opentype = require('opentype.js');
const { levelFile } = require('@omega.js/config');

const FONT_EXTENSIONS = ['.otf', '.ttf', '.woff'];

const SYSTEM_FONT_DIRS = [
  join(homedir(), 'Library', 'Fonts'),
  '/Library/Fonts',
  '/System/Library/Fonts',
];

/**
 * Find a font file by name (without extension).
 *
 * @param {string} name - Font filename, e.g. 'Inter-Bold'
 * @param {string} brandRoot - Brand repo root (it names the company level too)
 * @param {object} [options]
 * @param {string|null} [options.companyRoot] - The company tree, as levelFile takes it
 * @param {object} [options.env] - The env object that names the machine home (default `process.env`)
 * @returns {string|null} Full path to the font file, or null
 */
function findFontFile(name, brandRoot, { companyRoot, env = process.env } = {}) {
  const names = FONT_EXTENSIONS.map((ext) => `${name}${ext}`);

  const held = levelFile(names.map((file) => join('assets', 'fonts', file)), { brandRoot, companyRoot, env });
  if (held) {
    return held.path;
  }

  for (const dir of SYSTEM_FONT_DIRS) {
    const filePath = names.map((file) => join(dir, file)).find((candidate) => jetpack.exists(candidate));
    if (filePath) {
      return filePath;
    }
  }

  return null;
}

/**
 * Load and parse a font. The resolved PATH rides along with the parsed
 * font: the generator names the file it read when a glyph outline comes
 * out unusable, and a font name alone never says which of the
 * search dirs won.
 *
 * @param {string} name - Font filename without extension
 * @param {string} brandRoot - Brand repo root
 * @param {object} [options] - findFontFile's options
 * @returns {Object|null} `{ font, fontPath }`, or null when no file was found
 */
function loadFont(name, brandRoot, options) {
  const fontPath = findFontFile(name, brandRoot, options);
  if (!fontPath) {
    return null;
  }

  const buffer = jetpack.read(fontPath, 'buffer');
  // opentype.parse expects an ArrayBuffer
  const arrayBuffer = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  return { font: opentype.parse(arrayBuffer), fontPath };
}

module.exports = { loadFont, findFontFile };
