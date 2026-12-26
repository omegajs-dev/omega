/**
 * Font loader for the generated logos: resolves a font filename without
 * extension, such as `brand.font`, to a parsed opentype.js Font.
 *
 * Search order: `assets/fonts/` at the strongest level holding the font (the
 * brand's own, else its company tree's, else omega's), then the system font
 * directories. omega ships ONE font, STARTER_FONT, and `brand.font` has no
 * default: the brand or its company owns that choice.
 */
const { join } = require('node:path');
const { homedir } = require('node:os');
const jetpack = require('fs-jetpack');
const opentype = require('opentype.js');
const { levelFile } = require('@omega.js/config');

// The letter of a starter brandmark where no `brand.font` is set. The file is Inter 4.1's Latin
// part, the overlapping parts of a letter merged: `fill-rule="evenodd"` would show each overlap.
const STARTER_FONT = 'Inter-Bold';

const FONT_EXTENSIONS = ['.otf', '.ttf', '.woff'];

// The folder whose `assets/fonts/` is omega's own level
const FRAMEWORK_ROOT = join(__dirname, '..', '..', '..');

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

  const held = levelFile(names.map((file) => join('assets', 'fonts', file)), { brandRoot, companyRoot, frameworkRoot: FRAMEWORK_ROOT, env });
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
 * @returns {Object} `{ font, fontPath }`
 * @throws {Error} When no file was found: a font that is named and missing is a failed intent
 */
function loadFont(name, brandRoot, options) {
  const fontPath = findFontFile(name, brandRoot, options);
  if (!fontPath) {
    throw new Error(`font "${name}" not found: looked in assets/fonts/ of the brand, of its company and of omega itself, then in the system font dirs`);
  }

  const buffer = jetpack.read(fontPath, 'buffer');
  // opentype.parse expects an ArrayBuffer
  const arrayBuffer = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  return { font: opentype.parse(arrayBuffer), fontPath };
}

module.exports = { STARTER_FONT, loadFont, findFontFile };
