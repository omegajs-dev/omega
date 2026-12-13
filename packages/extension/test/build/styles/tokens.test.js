// Build-layer pins for the cross-target token channel: the --omega-*
// sheet is vendored from @omega.js/web at prepare (package.json
// omega.vendorAssets → dist/assets/css/tokens/), and the omega-extension
// entry emits it BEFORE the theme so theme rules can override.

const fs = require('fs');
const path = require('path');
const assert = require('node:assert/strict');
const { describe, test, steps, mkTmp } = require('@omega.js/extension/test');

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
    assert.strictEqual(sheet.includes('--omega-ground'), true);
    assert.strictEqual(sheet.includes('--omega-accent'), true);
    assert.strictEqual(sheet.includes('prefers-color-scheme'), true);
  }));

  test('entry emits tokens before the theme and consumes the accent', step(() => {
    const entry = fs.readFileSync(path.join(PACKAGE_ROOT, 'dist', 'assets', 'css', 'omega-extension.scss'), 'utf8');
    const tokensAt = entry.indexOf("@use 'tokens/index'");
    const themeAt = entry.indexOf("@use 'theme'");

    assert.strictEqual(tokensAt > -1, true);
    assert.strictEqual(themeAt > -1, true);
    assert.strictEqual(tokensAt < themeAt, true);
    assert.strictEqual(entry.includes('accent-color: var(--omega-accent)'), true);
  }));

  test('entry compiles with the token contract in the output', step(() => {
    const sass = require('sass');

    // The entry pulls '_component-specific' from the CONSUMER's dist at
    // build time (the sass task generates a stub there): stub it here.
    const stubDir = mkTmp('omega-ext-tokens-');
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

      assert.strictEqual(css.includes('--omega-ground'), true);
      assert.strictEqual(css.includes('accent-color: var(--omega-accent)'), true);
    } finally {
      fs.rmSync(stubDir, { recursive: true, force: true });
    }
  }));
});
