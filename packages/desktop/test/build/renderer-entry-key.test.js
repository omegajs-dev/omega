// The renderer bundle's output key. esbuild writes one `[name].bundle.js` per
// entry KEY, derived from the path glob hands back for
// `src/assets/js/components/<name>/index.js`. On Windows glob returns
// `settings\index.js`, so a derivation stripping only a forward-slash
// `/index.js` would spell EVERY key `index.js` and the package run would die on
// "Two output files share the same path but have different contents". The
// derivation accepts either separator: the same entry, spelled either way,
// names the same bundle.

const path = require('path');
const assert = require('node:assert/strict');
const { describe, test, steps } = require('@omega.js/desktop/test');

const FRAMEWORK_ROOT = path.join(__dirname, '..', '..');
const { rendererEntryKey } = require(path.join(FRAMEWORK_ROOT, 'dist', 'gulp', 'tasks', 'bundle.js'));

describe('renderer entry keys (#806): one bundle name per component, on every platform', () => {
  const step = steps();

  test('a posix relative path names the component directory', step(() => {
    assert.strictEqual(rendererEntryKey('settings/index.js'), 'settings');
  }));

  test('the Windows spelling of the same entry names the same bundle', step(() => {
    assert.strictEqual(rendererEntryKey('settings\\index.js'), 'settings');
  }));
});
