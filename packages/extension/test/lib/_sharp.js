/**
 * sharp, for a suite that draws or reads a picture. No code of the package loads it, so an
 * installed package may have none, and such a suite skips there: `{ skip: SHARP_SKIP }`.
 */
let sharp = null;

try {
  sharp = require('sharp');
} catch (error) {
  if (error.code !== 'MODULE_NOT_FOUND') throw error;
}

const SHARP_SKIP = sharp ? false : 'needs sharp, a library of the monorepo\'s own suites';

module.exports = { sharp, SHARP_SKIP };
