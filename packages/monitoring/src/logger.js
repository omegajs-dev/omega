/**
 * The monitoring package's log tag, `[@omega.js/monitoring:<module>]`: this
 * package's binding of @omega.js/config's one runtime logger factory
 * (docs/shared/logging.md).
 *
 * CJS like the rest of the package: the backend and the electron main process
 * require() it, the browser bundles import it with standard interop.
 */
const { runtimeLogger } = require('@omega.js/config/runtime-logger');

const createLogger = runtimeLogger('@omega.js/monitoring');

module.exports = { createLogger };
