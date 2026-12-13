// Build-layer pins for the app-shell channel. The classy theme ships only the
// shell SKIN, so the core mechanics (the .omega-shell grid sheet and the
// app-shell module that drives it) are vendored from @omega.js/web at prepare
// into dist/assets/, and the entry loads the sheet BEFORE the theme.

const fs = require('fs');
const path = require('path');
const assert = require('node:assert/strict');
const { describe, test, steps } = require('@omega.js/desktop/test');

const PACKAGE_ROOT = path.join(__dirname, '..', '..', '..');

describe('omega shell: vendored core mechanics + entry wiring', () => {
  const step = steps();

  test('vendored shell sheet ships the geometry contract', step(() => {
    const vendored = path.join(PACKAGE_ROOT, 'dist', 'assets', 'css', 'shell', '_index.scss');
    assert.strictEqual(fs.existsSync(vendored), true);

    const sheet = fs.readFileSync(vendored, 'utf8');
    assert.ok(sheet.includes('--omega-shell-sidebar-w'), `expected ${JSON.stringify(sheet)} to include ${JSON.stringify('--omega-shell-sidebar-w')}`);
    assert.ok(sheet.includes('--omega-shell-rail-w'), `expected ${JSON.stringify(sheet)} to include ${JSON.stringify('--omega-shell-rail-w')}`);
    assert.ok(sheet.includes('data-shell-collapsed'), `expected ${JSON.stringify(sheet)} to include ${JSON.stringify('data-shell-collapsed')}`);
    assert.ok(sheet.includes('data-shell-open'), `expected ${JSON.stringify(sheet)} to include ${JSON.stringify('data-shell-open')}`);
  }));

  test('vendored app-shell module ships the declarative contract', step(() => {
    const vendored = path.join(PACKAGE_ROOT, 'dist', 'assets', 'js', 'core', 'app-shell.js');
    assert.strictEqual(fs.existsSync(vendored), true);

    const module = fs.readFileSync(vendored, 'utf8');
    assert.ok(module.includes('data-shell-toggle'), `expected ${JSON.stringify(module)} to include ${JSON.stringify('data-shell-toggle')}`);
    assert.ok(module.includes('data-shell-dismiss'), `expected ${JSON.stringify(module)} to include ${JSON.stringify('data-shell-dismiss')}`);
    assert.ok(module.includes("'shell.collapsed'"), `expected ${JSON.stringify(module)} to include ${JSON.stringify("'shell.collapsed'")}`);
    // The shell is built FROM the runtime instance it is handed, so the
    // vendored copy imports no runtime of its own.
    assert.ok(module.includes('export function createShell(omega)'), `expected ${JSON.stringify(module)} to include ${JSON.stringify('export function createShell(omega)')}`);
    assert.ok(!module.includes('@omega.js/client'), `expected ${JSON.stringify(module)} not to include ${JSON.stringify('@omega.js/client')}`);
  }));

  // The renderer builds `omega.shell` from ITSELF, exactly as web's runtime
  // does (`this.shell = createShell(this)`), off the vendored module
  test('the renderer builds omega.shell with createShell(omega)', step(() => {
    const renderer = fs.readFileSync(path.join(PACKAGE_ROOT, 'dist', 'renderer.js'), 'utf8');
    assert.ok(renderer.includes("const { createShell } = require('./assets/js/core/app-shell.js');"), `expected ${JSON.stringify(renderer)} to include ${JSON.stringify("const { createShell } = require('./assets/js/core/app-shell.js');")}`);
    assert.ok(renderer.includes('this.shell = createShell(this);'), `expected ${JSON.stringify(renderer)} to include ${JSON.stringify('this.shell = createShell(this);')}`);
  }));

  // The same function object the renderer calls, and it builds the shell API
  // off the instance's storage (an inert API when the page carries no shell)
  test('createShell(omega) returns the shell API off the instance it is handed', step(() => {
    const { createShell } = require(path.join(PACKAGE_ROOT, 'dist', 'assets', 'js', 'core', 'app-shell.js'));
    // createShell reads the global document, with no seam to hand it a copy.
    const savedDocument = globalThis.document;
    globalThis.document = { querySelector: () => null };
    try {
      const shell = createShell({ storage: { get: () => null, set: () => {} } });
      for (const name of ['isCollapsed', 'isOpen', 'setCollapsed', 'setOpen', 'toggleCollapsed', 'toggleOpen']) {
        assert.strictEqual(typeof shell[name], 'function');
      }
      assert.strictEqual(shell.isCollapsed(), false);
    } finally {
      if (savedDocument === undefined) delete globalThis.document;
      else globalThis.document = savedDocument;
    }
  }));

  // Renderer code imports vendored core modules by this alias. That it
  // RESOLVES is proved downstream, in the boot layer (the fixture consumer
  // imports app-shell through it and the built bundle is asserted there).
  test('renderer bundles declare the vendored core assets alias', step(() => {
    const task = fs.readFileSync(path.join(PACKAGE_ROOT, 'dist', 'gulp', 'tasks', 'bundle.js'), 'utf8');
    assert.ok(task.includes("'__main_assets__'"), `expected ${JSON.stringify(task)} to include ${JSON.stringify("'__main_assets__'")}`);
  }));

  test('entry loads the shell sheet before the theme', step(() => {
    const entry = fs.readFileSync(path.join(PACKAGE_ROOT, 'dist', 'assets', 'css', 'omega-desktop.scss'), 'utf8');
    const shellAt = entry.indexOf("@use 'shell/index'");
    const themeAt = entry.indexOf("@forward 'theme'");

    assert.strictEqual(shellAt > -1, true);
    assert.strictEqual(themeAt > -1, true);
    assert.strictEqual(shellAt < themeAt, true);
  }));

  test('entry compiles with the shell grid and tokens, skin layered after', step(() => {
    const sass = require('sass');
    const css = sass.compile(path.join(PACKAGE_ROOT, 'dist', 'assets', 'css', 'omega-desktop.scss'), {
      loadPaths: [
        path.join(PACKAGE_ROOT, 'dist', 'assets', 'css'),
        path.join(PACKAGE_ROOT, 'dist', 'assets', 'themes', 'classy'),
        path.join(PACKAGE_ROOT, 'dist', 'assets', 'themes'),
      ],
      silenceDeprecations: ['import', 'global-builtin', 'color-functions', 'if-function'],
    }).css;

    assert.ok(css.includes('--omega-shell-sidebar-w'), `expected ${JSON.stringify(css)} to include ${JSON.stringify('--omega-shell-sidebar-w')}`);
    assert.strictEqual(/\.omega-shell \{[^}]*display: grid/.test(css), true);
    assert.ok(css.includes('[data-shell-collapsed=true]'), `expected ${JSON.stringify(css)} to include ${JSON.stringify('[data-shell-collapsed=true]')}`);

    // Cascade: the core mechanics land before classy's naked-sidebar skin,
    // so the skin wins at equal specificity (same order as web's main.scss).
    const coreAt = css.indexOf('--omega-shell-sidebar-w');
    const skinAt = css.indexOf('.omega-shell__sidebar {\n  background: transparent');
    assert.strictEqual(skinAt > -1, true);
    assert.strictEqual(coreAt < skinAt, true);
  }));
});
