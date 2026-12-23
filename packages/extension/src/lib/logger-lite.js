// Runtime logger for every extension context (service worker, popup, options,
// content scripts): the extension's binding of @omega.js/config's one runtime
// logger factory. It prints `[@omega.js/extension:<name>]` with NO timestamp; the
// build-time logger (lib/logger.js) is the one that prefixes [HH:MM:SS].

// Libraries
const { runtimeLogger } = require('@omega.js/config/runtime-logger');

// Create a tagged console for one context or module, e.g. createLogger('popup').
const createLogger = runtimeLogger('@omega.js/extension');

// Export
module.exports = { createLogger };
