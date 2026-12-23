/**
 * The one runtime logger factory: every browser-side surface prints its lines
 * with the identity tag `[@omega.js/<package>:<module>]` through it
 * (docs/shared/logging.md). No timestamp: devtools and Cloud Logging stamp
 * their own lines. Browser-safe: it imports nothing.
 */

const METHODS = ['log', 'info', 'warn', 'error', 'debug'];

/**
 * Bind the logger factory to one package.
 * @param {string} packageName - The package segment of the tag, e.g. '@omega.js/client'.
 * @returns {function(string): object} That package's `createLogger(module)`: a
 *   console-shaped logger, `{ tag, log, info, warn, error, debug }`, whose calls carry the tag.
 */
function runtimeLogger(packageName) {
  return function createLogger(module) {
    const tag = `[${packageName}:${module}]`;

    // Getters returning a BOUND console method, never wrappers: devtools names the
    // frame that called console, so a wrapper would credit every line to this file.
    // Read at access time, so a console method swapped later is the one called.
    const logger = { tag };
    for (const method of METHODS) {
      Object.defineProperty(logger, method, {
        get: () => console[method].bind(console, tag),
        enumerable: true,
      });
    }

    return logger;
  };
}

module.exports = { runtimeLogger };
