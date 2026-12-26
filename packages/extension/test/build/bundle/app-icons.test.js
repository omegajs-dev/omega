// Build-layer tests for gulp/tasks/icons.js: the icon sizes come from the
// target's own config/icon.*, else the brand's assets/logo/brandmark.svg, and
// the build writes only into dist/. Each test stages a real project and runs the
// task fresh inside it (utils/package-project.js), sharp included.

const path  = require('path');
const fs    = require('fs');
const { once } = require('node:events');
const gulp  = require('gulp');
const jetpack = require('fs-jetpack');
const assert = require('node:assert/strict');
const { describe, test, ownEnv, mkTmp, SPAWN_TIMEOUT } = require('@omega.js/extension/test');
const { stageProject, inProject } = require('../../../dist/test/utils/package-project.js');
const { sharp, SHARP_SKIP } = require('../../lib/_sharp.js');

const RGB = { red: { r: 255, g: 0, b: 0 }, green: { r: 0, g: 255, b: 0 }, blue: { r: 0, g: 0, b: 255 } };

/**
 * Run the icons task in `dir`, in build mode so its watcher stands down.
 * @param {string} dir - The target project to run in.
 * @returns {Promise<*>} what the task completed with: an error, or nothing.
 */
async function runIcons(dir) {
  // A failed task is also emitted on the gulp instance, where gulp's CLI listens;
  // with no listener the emit throws instead of the series completing with it
  const listener = () => {};
  gulp.on('error', listener);
  try {
    // The lane keys the task's build module reads at load.
    const env = ownEnv({ OMEGA_ENVIRONMENT: undefined, OMEGA_BUILD_MODE: 'true' });
    return await inProject(dir, (task) => new Promise((resolve) => task(resolve)), 'gulp/tasks/icons.js', { env });
  } finally {
    gulp.off('error', listener);
  }
}

// An SVG painted edge to edge in one colour, `width` by `height`.
function brandmarkSvg(colour, width = 100, height = 100) {
  const { r, g, b } = RGB[colour];
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="${width}" height="${height}" fill="rgb(${r},${g},${b})"/></svg>`;
}

// The folder of an extension target inside a brand monorepo whose brandmark is red and wider than tall.
function stageBrand() {
  const root = mkTmp('extension-icons-brand-');
  const projectRoot = path.join(root, 'targets', 'extension');
  jetpack.write(path.join(root, 'config', 'omega.json5'), `{ brand: { id: 'staged', name: 'Staged' }, targets: { extension: { type: 'extension' } } }`);
  jetpack.write(path.join(root, 'assets', 'logo', 'brandmark.svg'), brandmarkSvg('red', 150, 100));
  jetpack.write(path.join(projectRoot, 'package.json'), '{ "name": "staged-ext", "version": "1.0.0" }');
  return projectRoot;
}

// The same brand with no brandmark of its own and a company whose brandmark is green. The company
// tree is as a deploy's runner holds it: the generated layer beside the brand config.
function stageCompanyBrand() {
  const projectRoot = stageBrand();
  const brandRoot = path.join(projectRoot, '..', '..');
  const brandmark = path.join(brandRoot, 'config', 'company-resolved', 'assets', 'logo', 'brandmark.svg');
  jetpack.remove(path.join(brandRoot, 'assets'));
  jetpack.write(path.join(brandRoot, 'config', 'omega.json5'), `{ brand: { id: 'staged', name: 'Staged' }, company: { id: 'icons-fixture-co' }, targets: { extension: { type: 'extension' } } }`);
  jetpack.write(path.join(brandRoot, 'config', 'company-resolved.json5'), `{ config: {}, company: { id: 'icons-fixture-co', name: 'Icons Co' } }`);
  jetpack.write(brandmark, brandmarkSvg('green', 150, 100));
  return { projectRoot, brandmark };
}

// A solid-colour PNG of the target's own at config/icon.png.
async function ownPng(projectRoot, colour) {
  jetpack.dir(path.join(projectRoot, 'config'));
  await sharp({ create: { width: 256, height: 256, channels: 4, background: { ...RGB[colour], alpha: 1 } } })
    .png().toFile(path.join(projectRoot, 'config', 'icon.png'));
}

// The colour name of the pixel at the given share of the width and height
// (the centre by default): its strongest channel, or 'clear'.
async function colourAt(file, x = 0.5, y = 0.5) {
  // The bytes, not the path: sharp answers a path it has read from its own cache
  const { data, info } = await sharp(fs.readFileSync(file)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const at = (Math.floor(info.height * y) * info.width + Math.floor(info.width * x)) * 4;
  const [r, g, b, alpha] = data.subarray(at, at + 4);
  if (alpha < 128) return 'clear';
  if (r > g && r > b) return 'red';
  return g > b ? 'green' : 'blue';
}

// Every file in the target's source tree (all but dist/) with its bytes.
function sourceTree(projectRoot) {
  return fs.readdirSync(projectRoot, { recursive: true })
    .filter((rel) => rel.split(path.sep)[0] !== 'dist' && fs.statSync(path.join(projectRoot, rel)).isFile())
    .sort()
    .map((rel) => [rel, fs.readFileSync(path.join(projectRoot, rel)).toString('base64')]);
}

const icon = (projectRoot, size) => path.join(projectRoot, 'dist', 'assets', 'images', 'icons', `icon-${size}x.png`);

describe('icons task: config/icon.* wins, else the brand brandmark, and only dist/ is written', { skip: SHARP_SKIP }, () => {
  test('no config/icon.*: the icon sizes come from the brand brandmark, square, the mark contained on a clear ground', async () => {
    const projectRoot = stageBrand();
    const failure = await runIcons(projectRoot);

    assert.ok(!failure);
    for (const size of [16, 128]) {
      const { width, height } = await sharp(icon(projectRoot, size)).metadata();
      assert.deepStrictEqual([width, height], [size, size]);
      assert.strictEqual(await colourAt(icon(projectRoot, size)), 'red');
      assert.strictEqual(await colourAt(icon(projectRoot, size), 0.5, 0), 'clear');
    }
  });

  test('no config/icon.* and no brandmark of the brand\'s own: the icons come from the company\'s, squared the same way', async () => {
    const { projectRoot } = stageCompanyBrand();

    const failure = await runIcons(projectRoot);

    assert.ok(!failure);
    assert.strictEqual(await colourAt(icon(projectRoot, 128)), 'green');
    assert.strictEqual(await colourAt(icon(projectRoot, 128), 0.5, 0), 'clear');
  });

  test('in dev an edit to the company\'s brandmark makes the icons again', async (t) => {
    const { projectRoot, brandmark } = stageCompanyBrand();
    // The task keeps no handle on its watcher, so the real one is kept here to close it
    const watchers = [];
    const { watch } = gulp;
    t.mock.method(gulp, 'watch', (...args) => {
      const watcher = watch(...args);
      watchers.push(watcher);
      return watcher;
    });
    t.after(() => Promise.all(watchers.map((watcher) => watcher.close())));

    const env = ownEnv({ OMEGA_ENVIRONMENT: undefined, OMEGA_BUILD_MODE: undefined });
    await inProject(projectRoot, async (task) => {
      await new Promise((resolve) => task(resolve));
      await once(watchers[0], 'ready');
      assert.strictEqual(await colourAt(icon(projectRoot, 128)), 'green');

      // Saved again until it lands: an OS watcher can drop an edit made as it reports ready
      await t.waitFor(async () => {
        const colour = await colourAt(icon(projectRoot, 128));
        if (colour !== 'blue') jetpack.write(brandmark, brandmarkSvg('blue'));
        assert.strictEqual(colour, 'blue');
      }, { timeout: SPAWN_TIMEOUT, interval: 2000 });
    }, 'gulp/tasks/icons.js', { env });
  });

  test('config/icon.png is the source over the brand brandmark', async () => {
    const projectRoot = stageBrand();
    await ownPng(projectRoot, 'green');

    const failure = await runIcons(projectRoot);

    assert.ok(!failure);
    assert.strictEqual(await colourAt(icon(projectRoot, 128)), 'green');
  });

  test('config/icon.svg and config/icon.png both present: the svg is the source', async () => {
    const projectRoot = stageBrand();
    jetpack.write(path.join(projectRoot, 'config', 'icon.svg'), brandmarkSvg('blue'));
    await ownPng(projectRoot, 'green');

    const failure = await runIcons(projectRoot);

    assert.ok(!failure);
    assert.strictEqual(await colourAt(icon(projectRoot, 128)), 'blue');
  });

  test('no brand root and no config/icon.*: the build does not fail', async () => {
    const tmp = stageProject({});
    assert.ok(!(await runIcons(tmp)));
  });

  test('deriving from the brand brandmark writes nothing into the target source tree', async () => {
    const projectRoot = stageBrand();
    const before = sourceTree(projectRoot);

    const failure = await runIcons(projectRoot);

    assert.ok(!failure);
    assert.deepStrictEqual(sourceTree(projectRoot), before);
  });
});
