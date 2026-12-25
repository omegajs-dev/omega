/**
 * `omega update`: dependency freshness (npu-outdated semantics):
 * installed/wanted/latest + patch/minor/major per dep, a release the person's
 * own npm would refuse as too new QUARANTINED. A bare run installs the
 * non-quarantined, non-breaking set (`--major` opts into breaking) through
 * npu when present; `--dry-run` reports and installs nothing. The whole verb
 * is the shared devkit implementation.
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
