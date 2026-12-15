// framework-deps: the ONE reader of a framework's declared dependency set, behind the
// esbuild resolve hook in `bundle.js`.
// The contract it serves: a CONSUMER may import any library the framework declares by
// BARE specifier, and it resolves from the FRAMEWORK's own installation, one copy per
// bundle. Anything it does not declare, a transitive it merely carries included, is
// untouched and fails with the bundler's normal resolution error. See
// docs/devkit/index.md.

const fs = require('fs');
const path = require('path');
const { escapeRegex } = require('./escape-regex.js');

/**
 * The set of libraries a consumer may import by BARE specifier: every package the
 * framework declares as a dependency — no hand-curated list, the declared set IS
 * the list. `@omega.js/*` deps are excluded: the client is wired explicitly by each
 * framework and the private packages are vendored, so neither resolves through
 * node_modules here.
 * @param {string} frameworkRoot - the framework package's root (the dir holding its package.json)
 * @returns {string[]} dependency names
 */
function frameworkDependencyNames(frameworkRoot) {
  const pkg = JSON.parse(fs.readFileSync(path.join(frameworkRoot, 'package.json'), 'utf8'));
  return Object.keys(pkg.dependencies || {}).filter((name) => !name.startsWith('@omega.js/'));
}

/**
 * A matcher for those names: the bare specifier and any subpath of it
 * (`@tanstack/charts`, `@tanstack/charts/<subpath>`), and nothing else, so the hook stays off every
 * other import the bundler resolves.
 * @param {string[]} names - dependency names
 * @returns {RegExp} the matcher
 */
function frameworkDepsPattern(names) {
  return new RegExp(`^(${names.map(escapeRegex).join('|')})(/|$)`);
}

module.exports = { frameworkDependencyNames, frameworkDepsPattern };
