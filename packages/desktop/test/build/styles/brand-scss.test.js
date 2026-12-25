// Build-layer proof for the generated brand partial: ONE hex in `brand.color`
// decides both the compile-time accent Bootstrap derives from and the runtime
// --omega-accent ramp, on a real fixture project through the real sass task.
// Offline: a temp consumer with the scaffold's own main.scss, against dist assets.

const fs = require('fs');
const path = require('path');
const jetpack = require('fs-jetpack');
const assert = require('node:assert/strict');
const { describe, test, steps, mkTmp } = require('@omega.js/desktop/test');
const { SRC, inProject, endOf } = require('../../lib/_in-project.js');

const SCAFFOLD_MAIN = path.join(SRC, 'defaults', 'src', 'assets', 'scss', 'main.scss');

/** A consumer whose main.scss is the one the scaffold ships. */
function stageConsumer(color) {
  const tmp = mkTmp('desktop-brand-scss-');
  const accent = color ? `, color: "${color}"` : '';

  jetpack.write(path.join(tmp, 'config', 'omega.json5'), `{ brand: { id: "fixture", name: "Fixture"${accent} }, targets: { desktop: { type: "desktop" } } }`);
  jetpack.copy(SCAFFOLD_MAIN, path.join(tmp, 'src', 'assets', 'scss', 'main.scss'));

  return tmp;
}

/** Run the sass task with the fixture as the project root. */
async function runSassIn(dir) {
  assert.strictEqual(await inProject(dir, endOf, 'gulp/tasks/sass.js'), null);
}

describe('brand scss: brand.color drives $primary and the runtime accent ramp', () => {
  const step = steps();

  test('brand.color writes the partial and paints the compiled bundle', step(async () => {
    const dir = stageConsumer('#ff0066');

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

    // The channels an opacity of the accent is mixed from come with it, in both modes...
    assert.ok(css.lastIndexOf('--omega-accent-rgb: 255, 0, 102') > css.lastIndexOf('--omega-accent-rgb: 37, 99, 235'), 'the brand\'s light channels come after the token sheet\'s');
    assert.ok(css.lastIndexOf('--omega-accent-rgb: 255, 51, 133') > css.lastIndexOf('--omega-accent-rgb: 84, 132, 239'), 'and so do the dark ones');
  }));

  test('a brand.color too pale for a light page is drawn darker, and fills a shape as it is', step(async () => {
    const dir = stageConsumer('#FFD600');

    await runSassIn(dir);

    const css = fs.readFileSync(path.join(dir, 'dist', 'assets', 'css', 'main.bundle.css'), 'utf8');

    // The value a bundle sets last is the one a light page paints
    assert.strictEqual([...css.matchAll(/--omega-accent: ?([^;}]+)/g)].at(-1)[1], '#9e8500', 'the shade that is drawn');
    assert.strictEqual([...css.matchAll(/--omega-accent-fill: ?([^;}]+)/g)].at(-1)?.[1], '#ffd600', 'the shade that fills');

    // What Bootstrap bakes from its primary reads the token.
    assert.match(css, /--bs-list-group-active-bg: ?var\(--omega-accent-fill\)/, 'the active item of a list group is filled');
  }));

  test('no brand.color compiles on the framework default', step(async () => {
    const dir = stageConsumer(null);

    await runSassIn(dir);

    const partial = fs.readFileSync(path.join(dir, 'dist', 'assets', 'scss', '_brand.scss'), 'utf8');
    assert.ok(partial.includes('$primary: #2563eb;'), `expected ${JSON.stringify(partial)} to include ${JSON.stringify('$primary: #2563eb;')}`);

    const css = fs.readFileSync(path.join(dir, 'dist', 'assets', 'css', 'main.bundle.css'), 'utf8');
    assert.ok(css.includes('--bs-primary: #2563eb'), `expected ${JSON.stringify(css)} to include ${JSON.stringify('--bs-primary: #2563eb')}`);
    assert.ok(css.includes('--omega-accent: #2563eb'), `expected ${JSON.stringify(css)} to include ${JSON.stringify('--omega-accent: #2563eb')}`);
  }));
});
