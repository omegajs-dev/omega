/**
 * `omega update`: devkit's runUpdate on this target, each install started as safe-install.js
 * starts any, and under `--dry-run` only named.
 */
const Logger = require('@omega.js/devkit/logger');
const { runUpdate, updateFlags } = require('@omega.js/devkit/update');

const logger = new Logger('update');

module.exports = async function (options) {
  await runUpdate({
    dir: process.cwd(),
    ...updateFlags(options),
    logger,
    env: options.env,
  });
};
