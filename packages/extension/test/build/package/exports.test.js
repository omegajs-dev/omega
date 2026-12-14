// Every node-safe entry in package.json#exports is require()-able from the built
// dist/ tree: each export path (`./dist/foo.js`) resolves against the package's dist.

const path = require('path');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/extension/test');

const PACKAGE_ROOT = path.resolve(__dirname, '..', '..', '..');
const DIST_ROOT    = path.join(PACKAGE_ROOT, 'dist');
const pkg = require(path.join(PACKAGE_ROOT, 'package.json'));

// Browser-context modules can't be plain-required from Node (they touch chrome.* /
// window.* without try/catch around the top-level usage), so the build layer asserts
// only the "node-safe" surface; the background/view layers exercise the rest.
const BROWSER_CONTEXT_KEYS = new Set([
  './background',
  './content',
  './popup',
  './sidepanel',
  './options',
  './page',
  './offscreen',
]);

describe('package.json#exports: node-safe entries resolve', () => {
  for (const [key, target] of Object.entries(pkg.exports || {}).filter(([entry]) => !BROWSER_CONTEXT_KEYS.has(entry))) {
    // A door that ships types is an object naming them beside its module.
    const relDistPath = target.default ?? target;
    test(`${key} → ${relDistPath}`, () => {
      // relDistPath looks like "./dist/lib/logger-lite.js": strip the leading
      // "./dist/" and resolve against the package's dist root.
      const abs = path.join(DIST_ROOT, relDistPath.replace(/^\.\/dist\//, ''));
      delete require.cache[abs];
      const mod = require(abs);
      assert.notStrictEqual(mod, undefined);
    });
  }
});
