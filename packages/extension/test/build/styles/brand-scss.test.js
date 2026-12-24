// Build-layer proof for the generated brand partial: ONE hex in
// `brand.color` decides both the compile-time accent Bootstrap derives from and
// the runtime --omega-accent ramp, on a real fixture project through the real
// sass task. The desktop framework carries the identical pin.
//
// Offline by construction: a temp consumer dir with a config and the scaffold's
// own main.scss, compiled against this package's dist assets.

const fs = require('fs');
const path = require('path');
const jetpack = require('fs-jetpack');
const assert = require('node:assert/strict');
const { describe, test, steps } = require('@omega.js/extension/test');
const { SRC, stageProject, inProject } = require('../../../dist/test/utils/package-project.js');

const SCAFFOLD_CSS = path.join(SRC, 'defaults', 'src', 'assets', 'css');

/** A consumer whose css tree is the one the scaffold ships. */
function stageConsumer(color) {
  const accent = color ? `, color: "${color}"` : '';
  const files = Object.fromEntries(jetpack.find(SCAFFOLD_CSS, { matching: '**/*', files: true, directories: false })
    .map((file) => [path.join('src', 'assets', 'css', path.relative(SCAFFOLD_CSS, file)), jetpack.read(file)]));

  return stageProject({
    pkg: '{ "name": "fixture", "version": "1.0.0" }\n',
    config: `{ brand: { id: "fixture", name: "Fixture"${accent} }, targets: { extension: { type: "extension" } } }`,
    files,
  });
}

/**
 * Run the sass compile with the fixture as the project root. The cwd stays on
 * the fixture until the stream FINISHES: gulp's dest() resolves its output dir
 * when the file is written, not when src() is called.
 */
function runSassIn(dir) {
  return inProject(dir, ({ sass }) => new Promise((resolve, reject) => {
    sass((error) => (error ? reject(error) : resolve()));
  }), 'gulp/tasks/sass.js');
}

/** The compiled bundle, whitespace-normalized so the formatter cannot matter. */
function readBundle(dir) {
  return fs.readFileSync(path.join(dir, 'dist', 'assets', 'css', 'main.bundle.css'), 'utf8').replace(/\s+/g, ' ');
}

describe('brand scss: brand.color drives $primary and the runtime accent ramp', () => {
  const step = steps();

  test('brand.color writes the partial and paints the compiled bundle', step(async () => {
    const dir = stageConsumer('#ff0066');

    await runSassIn(dir);

    const partial = fs.readFileSync(path.join(dir, 'dist', 'assets', 'css', '_brand.scss'), 'utf8');
    assert.strictEqual(partial.includes('$primary: #ff0066;'), true);

    const css = readBundle(dir);

    // Bootstrap's primary compiled from the same hex...
    assert.strictEqual(css.includes('--bs-primary: #ff0066'), true);

    // ...and the runtime ramp, AFTER the token sheet's placeholder so it
    // wins the cascade (a used module's css emits at its load position,
    // which is why the scaffold includes the mixin instead).
    assert.strictEqual(css.includes('--omega-accent: #ff0066'), true);
    assert.strictEqual(css.includes('--omega-accent-hover: #db0058'), true);
    assert.strictEqual(css.lastIndexOf('--omega-accent: #ff0066') > css.lastIndexOf('--omega-accent: #2563eb'), true);

    // The dark variant rides the same stamps as the token sheet.
    // (the minifier drops the space after the colon in the query)
    assert.strictEqual(/@media \(prefers-color-scheme: ?dark\)[\s\S]*?--omega-accent: #ff3385/.test(css), true);
    assert.strictEqual(/\[data-bs-theme=["']?dark["']?\][\s\S]*?--omega-accent: #ff3385/.test(css), true);

    // The channels an opacity of the accent is mixed from come with it, in both modes
    // (the minifier drops the spaces between them)...
    assert.ok(css.lastIndexOf('--omega-accent-rgb: 255,0,102') > css.lastIndexOf('--omega-accent-rgb: 37,99,235'), 'the brand\'s light channels come after the token sheet\'s');
    assert.ok(css.lastIndexOf('--omega-accent-rgb: 255,51,133') > css.lastIndexOf('--omega-accent-rgb: 84,132,239'), 'and so do the dark ones');
  }));

  test('a brand.color too pale for a light page is drawn darker, and fills a shape as it is', step(async () => {
    const dir = stageConsumer('#FFD600');

    await runSassIn(dir);

    const css = readBundle(dir);

    // The value a bundle sets last is the one a light page paints
    assert.strictEqual([...css.matchAll(/--omega-accent: ?([^;}]+)/g)].at(-1)[1], '#9e8500', 'the shade that is drawn');
    assert.strictEqual([...css.matchAll(/--omega-accent-fill: ?([^;}]+)/g)].at(-1)?.[1], '#ffd600', 'the shade that fills');

    // What Bootstrap bakes from its primary reads the token.
    assert.match(css, /--bs-list-group-active-bg: ?var\(--omega-accent-fill\)/, 'the active item of a list group is filled');
  }));

  test('no brand.color compiles on the framework default', step(async () => {
    const dir = stageConsumer(null);

    await runSassIn(dir);

    const partial = fs.readFileSync(path.join(dir, 'dist', 'assets', 'css', '_brand.scss'), 'utf8');
    assert.strictEqual(partial.includes('$primary: #2563eb;'), true);

    const css = readBundle(dir);
    assert.strictEqual(css.includes('--bs-primary: #2563eb'), true);
    assert.strictEqual(css.includes('--omega-accent: #2563eb'), true);
  }));
});
