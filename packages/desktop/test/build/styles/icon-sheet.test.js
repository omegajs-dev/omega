// Build-layer pins for the shared icon sheet: icon presentation lives
// ONCE in @omega.js/web and is vendored here at prepare (package.json
// omega.vendorAssets → dist/assets/css/core/_fontawesome.scss), so desktop
// icons get the same square glyph-centered box and the same animation
// utilities web has instead of a hand-written sheet that drifts.

const fs = require('fs');
const path = require('path');
const assert = require('node:assert/strict');
const { describe, test, steps } = require('@omega.js/desktop/test');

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
    assert.ok(sheet.includes('i[data-omega-fa]'), `expected ${JSON.stringify(sheet)} to include ${JSON.stringify('i[data-omega-fa]')}`);
    assert.ok(sheet.includes('@keyframes fa-spin'), `expected ${JSON.stringify(sheet)} to include ${JSON.stringify('@keyframes fa-spin')}`);
    assert.ok(sheet.includes('prefers-reduced-motion'), `expected ${JSON.stringify(sheet)} to include ${JSON.stringify('prefers-reduced-motion')}`);
  }));

  test('entry compiles the box rule and the reduced-motion park into the output', step(() => {
    const sass = require('sass');
    const css = sass.compile(path.join(PACKAGE_ROOT, 'dist', 'assets', 'css', 'omega-desktop.scss'), {
      loadPaths: [
        path.join(PACKAGE_ROOT, 'dist', 'assets', 'css'),
        path.join(PACKAGE_ROOT, 'dist', 'assets', 'themes', 'classy'),
        path.join(PACKAGE_ROOT, 'dist', 'assets', 'themes'),
      ],
      silenceDeprecations: ['import', 'global-builtin', 'color-functions', 'if-function'],
    }).css;

    // The renderer bootstrap stamps data-omega-fa on the <i> it fills
    // (renderer.js _wireFontAwesome), so that is the hook the box keys on.
    const box = css.match(/i\[data-omega-fa\] \{[^}]*\}/);
    assert.strictEqual(box !== null, true);
    assert.ok(box[0].includes('display: inline-flex'), `expected ${JSON.stringify(box[0])} to include ${JSON.stringify('display: inline-flex')}`);
    assert.ok(box[0].includes('width: 1em'), `expected ${JSON.stringify(box[0])} to include ${JSON.stringify('width: 1em')}`);
    assert.ok(box[0].includes('height: 1em'), `expected ${JSON.stringify(box[0])} to include ${JSON.stringify('height: 1em')}`);

    assert.ok(css.includes('@keyframes fa-spin'), `expected ${JSON.stringify(css)} to include ${JSON.stringify('@keyframes fa-spin')}`);

    // Its own park block, not just any reduced-motion at-rule the theme ships.
    assert.strictEqual(/@media \(prefers-reduced-motion: reduce\) \{\s*\.fa-spin,[^{]*\{\s*animation: none/.test(css), true);
  }));
});
