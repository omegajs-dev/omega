// The syntax floor the browser bundles compile to, READ from the manifest:
// esbuild's `target` follows `minimum_chrome_version` and
// `browser_specific_settings.gecko.strict_min_version`, so a consumer that raises
// or lowers either moves the bundler with it. The two fallbacks are the MV3
// minimums, the only constants: an extension declaring nothing still cannot load below them.

const path = require('path');
const assert = require('node:assert/strict');
const { describe, test, steps } = require('@omega.js/extension/test');

const FRAMEWORK_ROOT = path.join(__dirname, '..', '..', '..');
const task = require(path.join(FRAMEWORK_ROOT, 'dist', 'gulp', 'tasks', 'bundle.js'));

// The list webpack's `resolve.fallback` carried, verbatim: the browser answer
// to Node built-ins a bundled library imports on paths it never runs.
const RESOLVE_FALLBACK = ['fs', 'path', 'crypto', 'os', 'util', 'assert', 'stream', 'buffer', 'process'];

describe('bundle targets: the syntax floor is read from the manifest, with the MV3 minimums as the floor', () => {
  const step = steps();

  test('a manifest declaring no floors takes the MV3 minimums', step(() => {
    assert.deepStrictEqual(task.resolveSyntaxTarget({}), ['chrome88', 'firefox91']);
  }));

  test("a declared gecko strict_min_version IS the firefox floor", step(() => {
    const manifest = { browser_specific_settings: { gecko: { strict_min_version: '115.0' } } };
    assert.deepStrictEqual(task.resolveSyntaxTarget(manifest), ['chrome88', 'firefox115']);
  }));

  test('a declared minimum_chrome_version IS the chrome floor', step(() => {
    assert.deepStrictEqual(task.resolveSyntaxTarget({ minimum_chrome_version: '110' }), ['chrome110', 'firefox91']);
  }));

  test('a floor that is not a version is ignored: the minimum stands rather than an invented target', step(() => {
    assert.deepStrictEqual(task.resolveSyntaxTarget({ minimum_chrome_version: 'latest' }), ['chrome88', 'firefox91']);
  }));

  test('the browser Node-builtin shim list is the resolve.fallback list webpack carried', step(() => {
    assert.deepStrictEqual(task.BROWSER_EMPTY_MODULES, RESOLVE_FALLBACK);
  }));
});
