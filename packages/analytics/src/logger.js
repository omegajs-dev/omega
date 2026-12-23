/**
 * The analytics package's log tag, `[@omega.js/analytics:<module>]`: this
 * package's binding of @omega.js/config's one runtime logger factory
 * (docs/shared/logging.md). It prints no timestamp, in a browser bundle and in
 * a Cloud Function alike.
 *
 * CJS like the rest of the package: the desktop main process and the backend
 * require() it, the browser bundles import it with standard interop.
 */
const { runtimeLogger } = require('@omega.js/config/runtime-logger');

const createLogger = runtimeLogger('@omega.js/analytics');

module.exports = { createLogger };
