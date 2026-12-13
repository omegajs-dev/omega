// Build-layer proof for the generated brand partial: ONE hex in `brand.color`
// decides both the compile-time accent Bootstrap derives from and the runtime
// --omega-accent ramp, on a real fixture project through the real sass task.
// Offline: a temp consumer with the scaffold's own main.scss, against dist assets.

require('../../../dist/vendor/devkit/test/temp-home.js');
const fs = require('fs');
const path = require('path');
const jetpack = require('fs-jetpack');
const assert = require('node:assert/strict');
const { describe, test, steps, mkTmp } = require('@omega.js/desktop/test');

const SRC = path.join(__dirname, '..', '..', '..', 'dist');
const SCAFFOLD_MAIN = path.join(SRC, 'defaults', 'src', 'assets', 'scss', 'main.scss');

/** A consumer whose main.scss is the one the scaffold ships. */
function stageConsumer(color) {
  const tmp = mkTmp('desktop-brand-scss-');
  const brand = color ? `{ id: "fixture", color: "${color}" }` : '{ id: "fixture" }';

  jetpack.write(path.join(tmp, 'config', 'omega.json5'), `{ brand: ${brand}, targets: { desktop: {} } }`);
  jetpack.copy(SCAFFOLD_MAIN, path.join(tmp, 'src', 'assets', 'scss', 'main.scss'));

  return tmp;
}

/**
 * Run the sass task with the fixture as the project root. Both the task and the
 * build module resolve that root at REQUIRE time, so each run gets a fresh
 * copy of both.
 */
function runSassIn(dir) {
  // The process has one cwd and the module reads it with no root in its place: borrow it, hand it back.
  const oldCwd = process.cwd();
  for (const key of Object.keys(require.cache)) {
    if (key.includes(`${path.sep}build.js`) || key.endsWith(`tasks${path.sep}sass.js`)) delete require.cache[key];
  }

  try {
    process.chdir(dir);
    const sassTask = require(path.join(SRC, 'gulp', 'tasks', 'sass.js'));
    return new Promise((resolve, reject) => sassTask((error) => (error ? reject(error) : resolve())));
  } finally {
    process.chdir(oldCwd);
  }
}

describe('brand scss: brand.color drives $primary and the runtime accent ramp', () => {
  const step = steps();

  test('brand.color writes the partial and paints the compiled bundle', step(async () => {
    const dir = stageConsumer('#ff0066');

    try {
      await runSassIn(dir);

      const partial = fs.readFileSync(path.join(dir, 'dist', 'assets', 'scss', '_brand.scss'), 'utf8');
      assert.ok(partial.includes('$primary: #ff0066;'), `expected ${JSON.stringify(partial)} to include ${JSON.stringify('$primary: #ff0066;')}`);

      const css = fs.readFileSync(path.join(dir, 'dist', 'assets', 'css', 'main.bundle.css'), 'utf8');

      // Bootstrap's primary compiled from the same hex...
      assert.ok(css.includes('--bs-primary: #ff0066'), `expected ${JSON.stringify(css)} to include ${JSON.stringify('--bs-primary: #ff0066')}`);

      // ...and the runtime ramp, AFTER the token sheet's placeholder so it
      // wins the cascade (a used module's css emits at its load position,
      // which is why the scaffold includes the mixin instead).
      assert.ok(css.includes('--omega-accent: #ff0066'), `expected ${JSON.stringify(css)} to include ${JSON.stringify('--omega-accent: #ff0066')}`);
      assert.ok(css.includes('--omega-accent-hover: #db0058'), `expected ${JSON.stringify(css)} to include ${JSON.stringify('--omega-accent-hover: #db0058')}`);
      assert.strictEqual(css.lastIndexOf('--omega-accent: #ff0066') > css.lastIndexOf('--omega-accent: #2563eb'), true);

      // The dark variant rides the same stamps as the token sheet.
      assert.strictEqual(/@media \(prefers-color-scheme: dark\)[\s\S]*?--omega-accent: #ff3385/.test(css), true);
      assert.strictEqual(/\[data-bs-theme=["']?dark["']?\][\s\S]*?--omega-accent: #ff3385/.test(css), true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }));

  test('no brand.color compiles on the framework default', step(async () => {
    const dir = stageConsumer(null);

    try {
      await runSassIn(dir);

      const partial = fs.readFileSync(path.join(dir, 'dist', 'assets', 'scss', '_brand.scss'), 'utf8');
      assert.ok(partial.includes('$primary: #2563eb;'), `expected ${JSON.stringify(partial)} to include ${JSON.stringify('$primary: #2563eb;')}`);

      const css = fs.readFileSync(path.join(dir, 'dist', 'assets', 'css', 'main.bundle.css'), 'utf8');
      assert.ok(css.includes('--bs-primary: #2563eb'), `expected ${JSON.stringify(css)} to include ${JSON.stringify('--bs-primary: #2563eb')}`);
      assert.ok(css.includes('--omega-accent: #2563eb'), `expected ${JSON.stringify(css)} to include ${JSON.stringify('--omega-accent: #2563eb')}`);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }));
});
