/**
 * emptyModulesPlugin: every specifier in the list answers ONE empty CommonJS
 * module. Libraries import `fs`, `path` or `crypto` on code paths a browser never
 * takes, and esbuild would fail the build on them.
 *
 * The substitution is UNCONDITIONAL: a listed name is never resolved first. That
 * is the point for a name that WOULD resolve: `electron` does from a desktop
 * project, and would inline the real package into a renderer that must never
 * reach it. Anything NOT listed fails with esbuild's normal resolution error.
 */

const { escapeRegex } = require('./escape-regex.js');

const NAMESPACE = 'omega-empty-module';

/**
 * @param {string[]} names - the specifiers to answer with an empty module
 * @returns {object} the esbuild plugin
 */
function emptyModulesPlugin(names) {
  if (!Array.isArray(names) || names.length === 0) {
    // Registering the hook with nothing to answer means the caller believes it
    // shimmed something and did not — the exact bug this plugin exists to stop.
    throw new Error('[devkit empty-modules] names must be a non-empty array of specifiers to answer with an empty module');
  }

  // `node:` prefixed specifiers name the same built-ins and must shim the same.
  const filter = new RegExp(`^(node:)?(${names.map(escapeRegex).join('|')})$`);

  return {
    name: 'omega-empty-modules',
    setup(build) {
      build.onResolve({ filter }, (args) => ({ path: args.path, namespace: NAMESPACE }));
      // CommonJS, so a named import of anything reads as undefined at runtime
      // rather than failing the build — webpack's `false` fallback did the same.
      build.onLoad({ filter: /.*/, namespace: NAMESPACE }, () => ({
        contents: 'module.exports = {};',
        loader: 'js',
      }));
    },
  };
}

module.exports = { emptyModulesPlugin, NAMESPACE };
