/**
 * The web runtime's log tag, `[@omega.js/web:<module>]` (docs/shared/logging.md).
 * No timestamp: devtools already stamps runtime lines.
 *
 * Web's OWN file on purpose: @omega.js/client's `createLogger` would stamp the
 * wrong package segment, and core/js resolves through the `__main_assets__`
 * layer alias rather than the package graph.
 */

// The package segment — this file IS @omega.js/web, so it is a literal.
const PACKAGE = '@omega.js/web';

// Create a tagged console for one module, e.g. createLogger('auth').
export function createLogger(module) {
  const tag = `[${PACKAGE}:${module}]`;

  // GETTERS returning a BOUND console method, not wrapper arrows: devtools names
  // the frame that called console, so a wrapper would make every line read as
  // coming from this file. Resolved at ACCESS time, so a test that swaps
  // console[method] still sees its own stub.
  const logger = { tag };
  for (const method of ['log', 'info', 'warn', 'error', 'debug']) {
    Object.defineProperty(logger, method, {
      get: () => console[method].bind(console, tag),
      enumerable: true,
    });
  }

  return logger;
}

export default createLogger;
