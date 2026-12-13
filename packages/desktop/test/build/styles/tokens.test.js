// Build-layer pins for the cross-target token channel: the --omega-*
// sheet is vendored from @omega.js/web at prepare (package.json
// omega.vendorAssets → dist/assets/css/tokens/), and the omega-desktop entry
// emits it BEFORE the theme so theme rules can override.

const fs = require('fs');
const path = require('path');
const assert = require('node:assert/strict');
const { describe, test, steps } = require('@omega.js/desktop/test');

const PACKAGE_ROOT = path.join(__dirname, '..', '..', '..');

describe('omega tokens: vendored cross-target sheet + entry wiring', () => {
  const step = steps();

  // Fidelity to the web source is the devkit vendor unit test's job (and
  // the prepare hook fails loud on a missing source); here we pin that
  // the shipped sheet carries the contract. No @omega.js/web reference:
  // dist code never names publishable packages it doesn't depend on.
  test('vendored token sheet ships the cross-target contract', step(() => {
    const vendored = path.join(PACKAGE_ROOT, 'dist', 'assets', 'css', 'tokens', '_index.scss');
    assert.strictEqual(fs.existsSync(vendored), true);

    const sheet = fs.readFileSync(vendored, 'utf8');
    assert.ok(sheet.includes('--omega-ground'), `expected ${JSON.stringify(sheet)} to include ${JSON.stringify('--omega-ground')}`);
    assert.ok(sheet.includes('--omega-accent'), `expected ${JSON.stringify(sheet)} to include ${JSON.stringify('--omega-accent')}`);
    assert.ok(sheet.includes('prefers-color-scheme'), `expected ${JSON.stringify(sheet)} to include ${JSON.stringify('prefers-color-scheme')}`);
  }));

  test('entry emits tokens before the theme and consumes the accent', step(() => {
    const entry = fs.readFileSync(path.join(PACKAGE_ROOT, 'dist', 'assets', 'css', 'omega-desktop.scss'), 'utf8');
    const tokensAt = entry.indexOf("@use 'tokens/index'");
    const themeAt = entry.indexOf("@use 'theme'");

    assert.strictEqual(tokensAt > -1, true);
    assert.strictEqual(themeAt > -1, true);
    assert.strictEqual(tokensAt < themeAt, true);
    assert.ok(entry.includes('accent-color: var(--omega-accent)'), `expected ${JSON.stringify(entry)} to include ${JSON.stringify('accent-color: var(--omega-accent)')}`);
  }));

  test('entry compiles with the token contract in the output', step(() => {
    const sass = require('sass');
    const css = sass.compile(path.join(PACKAGE_ROOT, 'dist', 'assets', 'css', 'omega-desktop.scss'), {
      loadPaths: [
        path.join(PACKAGE_ROOT, 'dist', 'assets', 'css'),
        path.join(PACKAGE_ROOT, 'dist', 'assets', 'themes', 'classy'),
        path.join(PACKAGE_ROOT, 'dist', 'assets', 'themes'),
      ],
      silenceDeprecations: ['import', 'global-builtin', 'color-functions', 'if-function'],
    }).css;

    assert.ok(css.includes('--omega-ground'), `expected ${JSON.stringify(css)} to include ${JSON.stringify('--omega-ground')}`);
    assert.ok(css.includes('accent-color: var(--omega-accent)'), `expected ${JSON.stringify(css)} to include ${JSON.stringify('accent-color: var(--omega-accent)')}`);
  }));
});
