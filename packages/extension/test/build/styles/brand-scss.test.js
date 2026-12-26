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
const { describe, test, steps, ownEnv } = require('@omega.js/extension/test');
const { SRC, stageProject, inProject } = require('../../../dist/test/utils/package-project.js');
const { contrast } = require('../../../dist/vendor/devkit/brand-tokens.js');
const { createCasePage } = require('../../../dist/vendor/devkit/test/case-page.js');
const { sharp, SHARP_SKIP } = require('../../lib/_sharp.js');

// A page with a sheet and no script, so no framework's bundle is named
const casePage = createCasePage({});

const SCAFFOLD_CSS = path.join(SRC, 'defaults', 'src', 'assets', 'css');

// The contrast a control's shape needs to be seen, by WCAG 1.4.11
const SEEN = 3;

// A checked box, a picked radio button and a box to half check
const CONTROLS = `<p><input type="checkbox" class="form-check-input" id="box" checked></p>
<p><input type="radio" class="form-check-input" id="radio" checked></p>
<p><input type="checkbox" class="form-check-input" id="half"></p>`;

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
function runSassIn(dir, env) {
  return inProject(dir, ({ sass }) => new Promise((resolve, reject) => {
    sass((error) => (error ? reject(error) : resolve()));
  }), 'gulp/tasks/sass.js', { env });
}

/** The compiled bundle as the task wrote it. */
const sheetOf = (dir) => fs.readFileSync(path.join(dir, 'dist', 'assets', 'css', 'main.bundle.css'), 'utf8');

/** The compiled bundle, whitespace-normalized so the formatter cannot matter. */
const readBundle = (dir) => sheetOf(dir).replace(/\s+/g, ' ');

/** The contrast of the lightest and the darkest paint in the middle of a control, its fill and its mark: 1 where only one is there. */
async function contrastIn(page, control) {
  const { x, y, width, height } = await (await page.$(control)).boundingBox();
  const clip = { x: x + (width / 4), y: y + (height / 4), width: width / 2, height: height / 2 };
  const { channels: [r, g, b] } = await sharp(await page.screenshot({ clip })).stats();

  return contrast(...['min', 'max'].map((end) => ({ r: r[end], g: g[end], b: b[end] })));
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
    assert.strictEqual(/@media \(prefers-color-scheme: ?dark\)[\s\S]*?--omega-accent: #ff3385/.test(css), true);
    assert.strictEqual(/\[data-bs-theme=["']?dark["']?\][\s\S]*?--omega-accent: #ff3385/.test(css), true);

    // The channels an opacity of the accent is mixed from come with it, in both modes.
    const setLast = (channels) => css.lastIndexOf(`--omega-accent-rgb: ${channels}`);
    assert.ok(setLast('255, 0, 102') > setLast('37, 99, 235'), 'the brand\'s light channels come after the token sheet\'s');
    assert.ok(setLast('255, 51, 133') > setLast('84, 132, 239'), 'and so do the dark ones');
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

// Last in the file: once no Chrome is found, every case after it skips too.
describe('brand scss: what Chrome keeps of the written sheet', { skip: SHARP_SKIP }, () => {
  test('a check mark, a dot and a dash are seen on a pale brand.color in dark mode, from the small sheet of a production build and from the long one', async () => {
    const dir = stageConsumer('#FFD600');
    const sheets = {};
    for (const [form, building] of [['small', 'true'], ['long', undefined]]) {
      await runSassIn(dir, ownEnv({ OMEGA_BUILD_MODE: building }));
      sheets[form] = sheetOf(dir);
    }
    assert.ok(sheets.small.length < sheets.long.length, 'a production build writes the smaller sheet');

    for (const [form, css] of Object.entries(sheets)) {
      const { call, page } = await casePage({ html: `<html data-bs-theme="dark"><head><style>${css}</style></head><body>${CONTROLS}</body></html>` });
      // Sharp enough that a thin stroke is whole pixels
      await page.setViewport({ width: 400, height: 300, deviceScaleFactor: 4 });
      await call(() => { document.querySelector('#half').indeterminate = true; });

      for (const control of ['#box', '#radio', '#half']) {
        const ratio = await contrastIn(page, control);
        assert.ok(ratio >= SEEN, `the mark of ${control} in the ${form} sheet is ${ratio.toFixed(2)} to 1 on its fill`);
      }
    }
  });
});
