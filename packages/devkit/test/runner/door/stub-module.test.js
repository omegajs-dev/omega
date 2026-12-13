/**
 * `stubModule` against Node's real require cache: a require of the stubbed file
 * answers the stand-in, and the undo puts back what was cached before, or
 * nothing, so the next require loads the real file.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, mkTmp } = require('@omega.js/devkit/test');

const { stubModule } = require('../../../src/test/stub-module.js');

/** A real module file in its own scratch folder, exporting `{ real: true }`. */
function realModule() {
  const file = path.join(mkTmp('omega-stub-module-'), 'real.js');
  fs.writeFileSync(file, 'module.exports = { real: true };\n');
  return file;
}

describe('stubModule', () => {
  test('a require answers the stand-in until the undo, then loads the real file', () => {
    const file = realModule();
    const undo = stubModule(file, { real: false });

    assert.deepStrictEqual(require(file), { real: false });
    undo();
    assert.strictEqual(require.cache[file], undefined);
    assert.deepStrictEqual(require(file), { real: true });
  });

  test('the undo puts back the module that was cached before, the same object', () => {
    const file = realModule();
    const loaded = require(file);
    const undo = stubModule(file, { real: false });

    assert.deepStrictEqual(require(file), { real: false });
    undo();
    assert.strictEqual(require(file), loaded);
  });

  test('a relative path is refused, naming the absolute form it needs', () => {
    assert.throws(() => stubModule('./real.js', {}), { message: /stubModule takes an absolute path, not "\.\/real\.js"/ });
  });
});
