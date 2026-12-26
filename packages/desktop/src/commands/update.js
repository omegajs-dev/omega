/**
 * `omega update`: devkit's runUpdate on this target, each install started as safe-install.js
 * starts any, and under `--dry-run` only named.
 */
const build = require('../build.js');
const logger = build.logger('update');
const { runUpdate, updateFlags } = require('@omega.js/devkit/update');

module.exports = async function (options) {
  await runUpdate({
    dir: process.cwd(),
    ...updateFlags(options),
    logger,
    env: options.env,
  });
};
