/**
 * `omega version` — print the framework version.
 */
const Logger = require('@omega.js/devkit/logger');
const { PACKAGE_JSON } = require('../utils/package-root.js');

const logger = new Logger('version');

module.exports = async function (options) {
  logger.log(PACKAGE_JSON.version);
};
