// Build-layer pins for the app-shell channel: the classy theme ships only the
// shell SKIN, so the core mechanics (the .omega-shell grid sheet and the
// app-shell module that drives it) are vendored from @omega.js/web at prepare
// (package.json omega.vendorAssets → dist/assets/css/shell/ and
// dist/assets/js/core/), and the omega-extension entry loads the sheet BEFORE
// the theme so the skin layers over the mechanics.

const fs = require('fs');
const path = require('path');
const assert = require('node:assert/strict');
const { describe, test, steps, mkTmp } = require('@omega.js/extension/test');

const PACKAGE_ROOT = path.join(__dirname, '..', '..', '..');

describe('omega shell: vendored core mechanics + entry wiring', () => {
  const step = steps();

  test('vendored shell sheet ships the geometry contract', step(() => {
    const vendored = path.join(PACKAGE_ROOT, 'dist', 'assets', 'css', 'shell', '_index.scss');
    assert.strictEqual(fs.existsSync(vendored), true);

    const sheet = fs.readFileSync(vendored, 'utf8');
    assert.strictEqual(sheet.includes('--omega-shell-sidebar-w'), true);
    assert.strictEqual(sheet.includes('--omega-shell-rail-w'), true);
    assert.strictEqual(sheet.includes('data-shell-collapsed'), true);
    assert.strictEqual(sheet.includes('data-shell-open'), true);
  }));

  test('vendored app-shell module ships the declarative contract', step(() => {
    const vendored = path.join(PACKAGE_ROOT, 'dist', 'assets', 'js', 'core', 'app-shell.js');
    assert.strictEqual(fs.existsSync(vendored), true);

    const module = fs.readFileSync(vendored, 'utf8');
    assert.strictEqual(module.includes('data-shell-toggle'), true);
    assert.strictEqual(module.includes('data-shell-dismiss'), true);
    assert.strictEqual(module.includes("'shell.collapsed'"), true);
    // The shell is built FROM the runtime instance it is handed, so the
    // vendored copy imports no runtime of its own.
    assert.strictEqual(module.includes('export function createShell(omega)'), true);
    assert.strictEqual(module.includes('@omega.js/client'), false);
  }));

  test('component bundles resolve the vendored core assets alias', step(() => {
    const task = fs.readFileSync(path.join(PACKAGE_ROOT, 'dist', 'gulp', 'tasks', 'bundle.js'), 'utf8');
    assert.strictEqual(task.includes("'__main_assets__'"), true);
  }));

  test('entry loads the shell sheet before the theme', step(() => {
    const entry = fs.readFileSync(path.join(PACKAGE_ROOT, 'dist', 'assets', 'css', 'omega-extension.scss'), 'utf8');
    const shellAt = entry.indexOf("@use 'shell/index'");
    const themeAt = entry.indexOf("@forward 'theme'");

    assert.strictEqual(shellAt > -1, true);
    assert.strictEqual(themeAt > -1, true);
    assert.strictEqual(shellAt < themeAt, true);
  }));

  test('entry compiles with the shell grid and tokens, skin layered after', step(() => {
    const sass = require('sass');

    // The entry pulls '_component-specific' from the CONSUMER's dist at
    // build time (the sass task generates a stub there): stub it here.
    const stubDir = mkTmp('omega-ext-shell-');
    fs.writeFileSync(path.join(stubDir, '_component-specific.scss'), '// test stub\n');

    try {
      const css = sass.compile(path.join(PACKAGE_ROOT, 'dist', 'assets', 'css', 'omega-extension.scss'), {
        loadPaths: [
          path.join(PACKAGE_ROOT, 'dist', 'assets', 'css'),
          path.join(PACKAGE_ROOT, 'dist', 'assets', 'themes', 'classy'),
          stubDir,
        ],
        quietDeps: true,
        silenceDeprecations: ['import', 'global-builtin', 'color-functions'],
      }).css;

      assert.strictEqual(css.includes('--omega-shell-sidebar-w'), true);
      assert.strictEqual(/\.omega-shell \{[^}]*display: grid/.test(css), true);
      assert.strictEqual(css.includes('[data-shell-collapsed=true]'), true);

      // Cascade: the core mechanics land before classy's naked-sidebar skin,
      // so the skin wins at equal specificity (same order as web's main.scss).
      const coreAt = css.indexOf('--omega-shell-sidebar-w');
      const skinAt = css.indexOf('.omega-shell__sidebar {\n  background: transparent');
      assert.strictEqual(skinAt > -1, true);
      assert.strictEqual(coreAt < skinAt, true);
    } finally {
      fs.rmSync(stubDir, { recursive: true, force: true });
    }
  }));
});
