// Build-layer tests for gulp/serve's electron resolution. In an npm-workspaces brand
// electron hoists to the brand root, so `<projectRoot>/node_modules/electron` never exists:
// we stage that shape in a temp dir (a hoisted electron, a target dir with none) and
// resolve from the app.

const path    = require('path');
const fs      = require('fs');
const os      = require('os');
const jetpack = require('fs-jetpack');
const assert = require('node:assert/strict');
const { describe, test, steps } = require('@omega.js/desktop/test');

const servePath = path.join(__dirname, '..', '..', '..', '..', 'dist', 'gulp', 'tasks', 'serve.js');

const SENTINEL = '/staged/electron/binary';

// Brand root with a hoisted electron; the target underneath carries none of its own.
function stageHoistedBrand() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-serve-'));
  const pkg = path.join(tmp, 'node_modules', 'electron');

  jetpack.write(path.join(pkg, 'package.json'), JSON.stringify({ name: 'electron', version: '0.0.0', main: 'index.js' }));
  jetpack.write(path.join(pkg, 'index.js'), `module.exports = ${JSON.stringify(SENTINEL)};\n`);
  jetpack.dir(path.join(tmp, 'targets', 'desktop'));

  return { tmp, targetDir: path.join(tmp, 'targets', 'desktop') };
}

describe('gulp/serve: electron resolution', () => {
  const step = steps();

  test('resolveElectron finds the brand-hoisted electron from a target with none', step(() => {
    const { targetDir } = stageHoistedBrand();
    const { resolveElectron } = require(servePath);

    assert.strictEqual(resolveElectron(targetDir), SENTINEL);
  }));

  test('an app-local path join cannot see the hoisted copy', step(() => {
    const { targetDir } = stageHoistedBrand();

    let error = null;
    try {
      require(path.join(targetDir, 'node_modules', 'electron'));
    } catch (e) {
      error = e;
    }
    assert.strictEqual(error && error.code, 'MODULE_NOT_FOUND');
  }));
});
