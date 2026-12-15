// Libraries
const build = require('../build.js');
const logger = build.logger('clean');
const { cleanDirs } = require('@omega.js/devkit/clean-dirs');
const { ensureTarget } = require('./lib/ensure-target.js');

// Dirs to clean
const dirs = [
  '.temp',
  '.cache',
  'dist',
  'release',
];

module.exports = async function (options) {
  // The local scaffold: dev, build and package clean before gulp runs,
  // and gulp itself is one of the peer deps the ensure installs.
  await ensureTarget({ log: (line) => logger.log(line), warn: (line) => logger.warn(line), env: options?.env });

  // Every run cleans, a `--quick` one included: quick trims the
  // electron-builder phase and nothing else.
  logger.log('Cleaning .temp, .cache, dist, release...');

  try {
    cleanDirs(dirs);
  } catch (e) {
    logger.error(`Error clearing directories: ${e}`);
  }
};
