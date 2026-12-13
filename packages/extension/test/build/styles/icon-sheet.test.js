// Build-layer pins for the shared icon sheet: icon presentation lives
// ONCE in @omega.js/web and is vendored here at prepare (package.json
// omega.vendorAssets → dist/assets/css/core/_fontawesome.scss), so extension
// surfaces ship the same square glyph-centered box and animation utilities web
// has instead of the commented-out stub that shipped no icon css at all.

const fs = require('fs');
const path = require('path');
const assert = require('node:assert/strict');
const { describe, test, steps, mkTmp } = require('@omega.js/extension/test');

const PACKAGE_ROOT = path.join(__dirname, '..', '..', '..');

describe('icon sheet: vendored cross-target sheet + entry wiring', () => {
  const step = steps();

  // Fidelity to the web source is the devkit vendor unit test's job (and
  // the prepare hook fails loud on a missing source). Here we pin that
  // the shipped sheet carries the contract. No @omega.js/web reference:
  // dist code never names publishable packages it doesn't depend on.
  test('vendored icon sheet ships the box and the parked animations', step(() => {
    const vendored = path.join(PACKAGE_ROOT, 'dist', 'assets', 'css', 'core', '_fontawesome.scss');
    assert.strictEqual(fs.existsSync(vendored), true);

    const sheet = fs.readFileSync(vendored, 'utf8');
    assert.strictEqual(sheet.includes('i[data-omega-fa]'), true);
    assert.strictEqual(sheet.includes('@keyframes fa-spin'), true);
    assert.strictEqual(sheet.includes('prefers-reduced-motion'), true);
  }));

  test('entry compiles the box rule and the reduced-motion park into the output', step(() => {
    const sass = require('sass');

    // The entry pulls '_component-specific' from the CONSUMER's dist at
    // build time (the sass task generates a stub there), so stub it here.
    const stubDir = mkTmp('omega-ext-icons-');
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

      // The shared client renderer stamps data-omega-fa on the <i> it fills
      // (src/lib/icons.js), so that is the hook the box keys on.
      const box = css.match(/i\[data-omega-fa\] \{[^}]*\}/);
      assert.strictEqual(box !== null, true);
      assert.strictEqual(box[0].includes('display: inline-flex'), true);
      assert.strictEqual(box[0].includes('width: 1em'), true);
      assert.strictEqual(box[0].includes('height: 1em'), true);

      assert.strictEqual(css.includes('@keyframes fa-spin'), true);

      // Its own park block, not just any reduced-motion at-rule the theme ships.
      assert.strictEqual(/@media \(prefers-reduced-motion: reduce\) \{\s*\.fa-spin,[^{]*\{\s*animation: none/.test(css), true);
    } finally {
      fs.rmSync(stubDir, { recursive: true, force: true });
    }
  }));
});
