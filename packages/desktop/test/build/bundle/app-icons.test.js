// Build-layer tests for lib/sign-helpers/resolve-icons.js: convention waterfall
// (platform > global > linux-via-windows > brand brandmark for the app slot >
// bundled) + retina derivation.

const path    = require('path');
const fs      = require('fs');
const os      = require('os');
const jetpack = require('fs-jetpack');
const sharp   = require('sharp');
const assert = require('node:assert/strict');
const { describe, test, steps } = require('@omega.js/desktop/test');

function stage() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-icons-'));
  const projectRoot    = path.join(root, 'project');
  const distRoot       = path.join(root, 'project', 'dist');
  const emDefaultsRoot = path.join(root, 'desktop-defaults');
  jetpack.dir(projectRoot);
  jetpack.dir(distRoot);
  jetpack.dir(emDefaultsRoot);
  return { root, projectRoot, distRoot, emDefaultsRoot };
}

// Emit a real PNG so sharp can read metadata (used for retina slots).
async function realPng(p, width, height) {
  jetpack.dir(path.dirname(p));
  await sharp({
    create: { width, height, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 1 } },
  }).png().toFile(p);
}

// Minimal PNG signature for slots that don't need sharp metadata (non-retina).
function fakePng(p) {
  jetpack.dir(path.dirname(p));
  fs.writeFileSync(p, Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]));
}

const RGB = { red: { r: 255, g: 0, b: 0 }, green: { r: 0, g: 255, b: 0 }, blue: { r: 0, g: 0, b: 255 } };

// A real solid-colour PNG, so a resolved icon can be told apart by its pixels.
async function solidPng(p, colour, size = 64) {
  jetpack.dir(path.dirname(p));
  await sharp({ create: { width: size, height: size, channels: 4, background: { ...RGB[colour], alpha: 1 } } }).png().toFile(p);
}

// A brandmark SVG painted edge to edge in one colour.
function brandmark(p, colour) {
  const { r, g, b } = RGB[colour];
  jetpack.write(p, `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100"><rect width="100" height="100" fill="rgb(${r},${g},${b})"/></svg>`);
}

// The colour name of the image's centre pixel: its strongest channel, or 'clear'.
async function centreColour(file) {
  const { data, info } = await sharp(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const at = (Math.floor(info.height / 2) * info.width + Math.floor(info.width / 2)) * 4;
  const [r, g, b, alpha] = data.subarray(at, at + 4);
  if (alpha < 128) return 'clear';
  if (r > g && r > b) return 'red';
  return g > b ? 'green' : 'blue';
}

// A desktop target inside a brand monorepo whose brandmark is red, with blue bundled defaults.
async function stageBrand() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-icons-brand-'));
  const brandRoot      = path.join(root, 'brand');
  const projectRoot    = path.join(brandRoot, 'targets', 'desktop');
  const distRoot       = path.join(projectRoot, 'dist');
  const emDefaultsRoot = path.join(root, 'desktop-defaults');
  jetpack.write(path.join(brandRoot, 'config', 'omega.json5'), `{ brand: { id: 'staged', name: 'Staged' }, targets: { desktop: { type: 'desktop' } } }`);
  brandmark(path.join(brandRoot, 'assets', 'logo', 'brandmark.svg'), 'red');
  jetpack.write(path.join(projectRoot, 'package.json'), '{ "name": "staged-desktop", "version": "1.0.0" }');
  jetpack.dir(distRoot);
  await solidPng(path.join(emDefaultsRoot, 'icons', 'mac', 'icon.png'), 'blue');
  await solidPng(path.join(emDefaultsRoot, 'icons', 'windows', 'icon.png'), 'blue');
  return { root, brandRoot, projectRoot, distRoot, emDefaultsRoot };
}

// Every file in the target's source tree (all but dist/) with its bytes.
function sourceTree(projectRoot) {
  return fs.readdirSync(projectRoot, { recursive: true })
    .filter((rel) => rel.split(path.sep)[0] !== 'dist' && fs.statSync(path.join(projectRoot, rel)).isFile())
    .sort()
    .map((rel) => [rel, fs.readFileSync(path.join(projectRoot, rel)).toString('base64')]);
}

describe('resolve-icons: convention waterfall + retina derivation', () => {
  const step = steps();

  test('falls back to @omega.js/desktop bundled defaults when consumer has nothing', step(async () => {
    const { root, projectRoot, distRoot, emDefaultsRoot } = stage();
    try {
      fakePng(path.join(emDefaultsRoot, 'icons', 'mac', 'icon.png'));
      fakePng(path.join(emDefaultsRoot, 'icons', 'windows', 'icon.png'));

      const { resolveAndCopy } = require(path.join(__dirname, '..', '..', '..', 'dist', 'lib', 'sign-helpers', 'resolve-icons.js'));
      const out = await resolveAndCopy({ config: {}, projectRoot, distRoot, emDefaultsRoot });

      assert.strictEqual(out.mac.app, path.join(distRoot, 'config', 'icons', 'mac', 'icon.png'));
      assert.strictEqual(out.windows.app, path.join(distRoot, 'config', 'icons', 'windows', 'icon.png'));
      assert.ok(jetpack.exists(out.mac.app));
      assert.ok(jetpack.exists(out.windows.app));
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }));

  test('platform-specific override beats bundled default', step(async () => {
    const { root, projectRoot, distRoot, emDefaultsRoot } = stage();
    try {
      fakePng(path.join(emDefaultsRoot, 'icons', 'mac', 'icon.png'));
      const consumerIcon = path.join(projectRoot, 'config', 'icons', 'mac', 'icon.png');
      fakePng(consumerIcon);
      fs.writeFileSync(consumerIcon, Buffer.from('consumer-bytes'));

      const { resolveAndCopy } = require(path.join(__dirname, '..', '..', '..', 'dist', 'lib', 'sign-helpers', 'resolve-icons.js'));
      const out = await resolveAndCopy({ config: {}, projectRoot, distRoot, emDefaultsRoot });

      const bytes = fs.readFileSync(out.mac.app);
      assert.strictEqual(bytes.toString(), 'consumer-bytes');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }));

  test('global/ fallback covers all platforms when no platform-specific override exists', step(async () => {
    const { root, projectRoot, distRoot, emDefaultsRoot } = stage();
    try {
      // Bundled defaults exist for all three platforms, but consumer-global wins.
      fakePng(path.join(emDefaultsRoot, 'icons', 'mac', 'icon.png'));
      fakePng(path.join(emDefaultsRoot, 'icons', 'windows', 'icon.png'));

      // Consumer ships ONE file at the global path. All three platforms pick it up.
      const globalIcon = path.join(projectRoot, 'config', 'icons', 'global', 'icon.png');
      fakePng(globalIcon);
      fs.writeFileSync(globalIcon, Buffer.from('global-bytes'));

      const { resolveAndCopy } = require(path.join(__dirname, '..', '..', '..', 'dist', 'lib', 'sign-helpers', 'resolve-icons.js'));
      const out = await resolveAndCopy({ config: {}, projectRoot, distRoot, emDefaultsRoot });

      for (const platform of ['mac', 'windows', 'linux']) {
        assert.notStrictEqual(out[platform].app, undefined);
        const bytes = fs.readFileSync(out[platform].app);
        assert.strictEqual(bytes.toString(), 'global-bytes');
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }));

  test('platform-specific override beats global fallback', step(async () => {
    const { root, projectRoot, distRoot, emDefaultsRoot } = stage();
    try {
      fakePng(path.join(emDefaultsRoot, 'icons', 'windows', 'icon.png'));

      // Global file exists.
      const globalIcon = path.join(projectRoot, 'config', 'icons', 'global', 'icon.png');
      fakePng(globalIcon);
      fs.writeFileSync(globalIcon, Buffer.from('global-bytes'));

      // Mac-specific override exists, and should win for macOS.
      const macIcon = path.join(projectRoot, 'config', 'icons', 'mac', 'icon.png');
      fakePng(macIcon);
      fs.writeFileSync(macIcon, Buffer.from('mac-specific-bytes'));

      const { resolveAndCopy } = require(path.join(__dirname, '..', '..', '..', 'dist', 'lib', 'sign-helpers', 'resolve-icons.js'));
      const out = await resolveAndCopy({ config: {}, projectRoot, distRoot, emDefaultsRoot });

      assert.strictEqual(fs.readFileSync(out.mac.app).toString(), 'mac-specific-bytes');
      assert.strictEqual(fs.readFileSync(out.windows.app).toString(), 'global-bytes');
      assert.strictEqual(fs.readFileSync(out.linux.app).toString(), 'global-bytes');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }));

  test('Windows tray falls back to Windows app icon when no tray.png exists', step(async () => {
    const { root, projectRoot, distRoot, emDefaultsRoot } = stage();
    try {
      fakePng(path.join(emDefaultsRoot, 'icons', 'windows', 'icon.png'));
      // No windows/tray.png anywhere.

      const { resolveAndCopy } = require(path.join(__dirname, '..', '..', '..', 'dist', 'lib', 'sign-helpers', 'resolve-icons.js'));
      const out = await resolveAndCopy({ config: {}, projectRoot, distRoot, emDefaultsRoot });

      assert.notStrictEqual(out.windows.tray, undefined);
      assert.strictEqual(out.windows.tray, out.windows.app);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }));

  test('Linux resolves through Windows bundled defaults when no Linux source exists', step(async () => {
    const { root, projectRoot, distRoot, emDefaultsRoot } = stage();
    try {
      fakePng(path.join(emDefaultsRoot, 'icons', 'windows', 'icon.png'));
      // No Linux bundled dir anywhere: Linux must walk the chain through Windows bundled.

      const { resolveAndCopy } = require(path.join(__dirname, '..', '..', '..', 'dist', 'lib', 'sign-helpers', 'resolve-icons.js'));
      const out = await resolveAndCopy({ config: {}, projectRoot, distRoot, emDefaultsRoot });

      // Linux gets its own dist path (icon copied INTO linux/), populated from the
      // Windows bundled source.
      assert.strictEqual(out.linux.app, path.join(distRoot, 'config', 'icons', 'linux', 'icon.png'));
      assert.ok(jetpack.exists(out.linux.app));
      // Tray: no tray source anywhere → linux.tray falls back to windows.tray, which
      // itself fell back to windows.app (the Windows-tray-to-Windows-app special case).
      assert.strictEqual(out.linux.tray, out.windows.app);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }));

  test('Linux: consumer windows/ override beats bundled (the linux→windows fallback)', step(async () => {
    const { root, projectRoot, distRoot, emDefaultsRoot } = stage();
    try {
      fakePng(path.join(emDefaultsRoot, 'icons', 'linux', 'icon.png'));
      // No bundled linux defaults; consumer ships a windows/ override.
      const winIcon = path.join(projectRoot, 'config', 'icons', 'windows', 'icon.png');
      fakePng(winIcon);
      fs.writeFileSync(winIcon, Buffer.from('win-consumer-bytes'));

      const { resolveAndCopy } = require(path.join(__dirname, '..', '..', '..', 'dist', 'lib', 'sign-helpers', 'resolve-icons.js'));
      const out = await resolveAndCopy({ config: {}, projectRoot, distRoot, emDefaultsRoot });

      // Linux pulled from the consumer's windows/ dir (the fallback), not bundled linux/.
      assert.strictEqual(fs.readFileSync(out.linux.app).toString(), 'win-consumer-bytes');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }));

  test('retina slots: source treated as @2x, @1x derived at half size', step(async () => {
    const { root, projectRoot, distRoot, emDefaultsRoot } = stage();
    try {
      fakePng(path.join(emDefaultsRoot, 'icons', 'mac', 'icon.png'));
      // Input source files at retina (native) size. @omega.js/desktop should emit both @1x + @2x in dist.
      // Tray input is `tray.png`; @omega.js/desktop renames the dist output to `trayTemplate.png` (macOS magic).
      await realPng(path.join(emDefaultsRoot, 'icons', 'mac', 'tray.png'), 32, 32);
      await realPng(path.join(emDefaultsRoot, 'icons', 'mac', 'dmg.png'), 1080, 760);

      const { resolveAndCopy } = require(path.join(__dirname, '..', '..', '..', 'dist', 'lib', 'sign-helpers', 'resolve-icons.js'));
      const out = await resolveAndCopy({ config: {}, projectRoot, distRoot, emDefaultsRoot });

      // Both @1x and @2x slots populated.
      assert.notStrictEqual(out.mac.tray, undefined);
      assert.notStrictEqual(out.mac.tray2x, undefined);
      assert.notStrictEqual(out.mac.dmg, undefined);
      assert.notStrictEqual(out.mac.dmg2x, undefined);
      // app slot has no retina flag.
      assert.strictEqual(out.mac.app2x, undefined);

      // Tray output filename is trayTemplate.png (renamed for macOS auto-inversion magic).
      assert.strictEqual(path.basename(out.mac.tray), 'trayTemplate.png');
      assert.strictEqual(path.basename(out.mac.tray2x), 'trayTemplate@2x.png');

      // @1x derived at half the @2x dimensions.
      const tray1xMeta = await sharp(out.mac.tray).metadata();
      const tray2xMeta = await sharp(out.mac.tray2x).metadata();
      assert.strictEqual(tray1xMeta.width, 16);
      assert.strictEqual(tray1xMeta.height, 16);
      assert.strictEqual(tray2xMeta.width, 32);
      assert.strictEqual(tray2xMeta.height, 32);

      const dmg1xMeta = await sharp(out.mac.dmg).metadata();
      const dmg2xMeta = await sharp(out.mac.dmg2x).metadata();
      assert.strictEqual(dmg1xMeta.width, 540);
      assert.strictEqual(dmg1xMeta.height, 380);
      assert.strictEqual(dmg2xMeta.width, 1080);
      assert.strictEqual(dmg2xMeta.height, 760);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }));

  test('consumer single-file retina source overrides bundled default', step(async () => {
    const { root, projectRoot, distRoot, emDefaultsRoot } = stage();
    try {
      fakePng(path.join(emDefaultsRoot, 'icons', 'mac', 'icon.png'));
      await realPng(path.join(emDefaultsRoot, 'icons', 'mac', 'tray.png'), 32, 32);
      // Consumer ships ONE file as `tray.png` (at @2x native size).
      const consumerTray = path.join(projectRoot, 'config', 'icons', 'mac', 'tray.png');
      await realPng(consumerTray, 32, 32);

      const { resolveAndCopy } = require(path.join(__dirname, '..', '..', '..', 'dist', 'lib', 'sign-helpers', 'resolve-icons.js'));
      const out = await resolveAndCopy({ config: {}, projectRoot, distRoot, emDefaultsRoot });

      assert.notStrictEqual(out.mac.tray, undefined);
      assert.notStrictEqual(out.mac.tray2x, undefined);
      // Output is still trayTemplate.png regardless of input name.
      assert.strictEqual(path.basename(out.mac.tray), 'trayTemplate.png');
      const tray1xMeta = await sharp(out.mac.tray).metadata();
      assert.strictEqual(tray1xMeta.width, 16);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }));

  test('global/ retina source covers all platforms (tray)', step(async () => {
    const { root, projectRoot, distRoot, emDefaultsRoot } = stage();
    try {
      fakePng(path.join(emDefaultsRoot, 'icons', 'mac', 'icon.png'));
      fakePng(path.join(emDefaultsRoot, 'icons', 'windows', 'icon.png'));

      // Consumer ships ONE tray file under global/.
      await realPng(path.join(projectRoot, 'config', 'icons', 'global', 'tray.png'), 32, 32);

      const { resolveAndCopy } = require(path.join(__dirname, '..', '..', '..', 'dist', 'lib', 'sign-helpers', 'resolve-icons.js'));
      const out = await resolveAndCopy({ config: {}, projectRoot, distRoot, emDefaultsRoot });

      assert.notStrictEqual(out.mac.tray, undefined);
      assert.notStrictEqual(out.mac.tray2x, undefined);
      assert.notStrictEqual(out.windows.tray, undefined);
      assert.notStrictEqual(out.linux.tray, undefined);

      // macOS @1x derived at half size from the global @2x source.
      const macTrayMeta = await sharp(out.mac.tray).metadata();
      assert.strictEqual(macTrayMeta.width, 16);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }));

  test('no app icon of its own: every platform takes the brand brandmark over the bundled default', step(async () => {
    const { root, brandRoot, projectRoot, distRoot, emDefaultsRoot } = await stageBrand();
    try {
      const { resolveAndCopy } = require(path.join(__dirname, '..', '..', '..', 'dist', 'lib', 'sign-helpers', 'resolve-icons.js'));
      const out = await resolveAndCopy({ config: {}, projectRoot, distRoot, emDefaultsRoot, brandRoot });

      for (const platform of ['mac', 'windows', 'linux']) {
        assert.strictEqual(await centreColour(out[platform].app), 'red');
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }));

  test('config/icons/mac/icon.png beats the brand brandmark on mac', step(async () => {
    const { root, brandRoot, projectRoot, distRoot, emDefaultsRoot } = await stageBrand();
    try {
      const macIcon = path.join(projectRoot, 'config', 'icons', 'mac', 'icon.png');
      await solidPng(macIcon, 'green');

      const { resolveAndCopy } = require(path.join(__dirname, '..', '..', '..', 'dist', 'lib', 'sign-helpers', 'resolve-icons.js'));
      const out = await resolveAndCopy({ config: {}, projectRoot, distRoot, emDefaultsRoot, brandRoot });

      assert.strictEqual(fs.readFileSync(out.mac.app).equals(fs.readFileSync(macIcon)), true);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }));

  test('no brand root: a brandmark-shaped file in a standalone project is ignored and the bundled default applies', step(async () => {
    const { root, projectRoot, distRoot, emDefaultsRoot } = stage();
    try {
      await solidPng(path.join(emDefaultsRoot, 'icons', 'mac', 'icon.png'), 'blue');
      await solidPng(path.join(emDefaultsRoot, 'icons', 'windows', 'icon.png'), 'blue');
      brandmark(path.join(projectRoot, 'assets', 'logo', 'brandmark.svg'), 'red');

      const { resolveAndCopy } = require(path.join(__dirname, '..', '..', '..', 'dist', 'lib', 'sign-helpers', 'resolve-icons.js'));
      const out = await resolveAndCopy({ config: {}, projectRoot, distRoot, emDefaultsRoot, brandRoot: null });

      for (const platform of ['mac', 'windows', 'linux']) {
        assert.strictEqual(await centreColour(out[platform].app), 'blue');
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }));

  test('resolving from the brand brandmark writes nothing into the target source tree', step(async () => {
    const { root, brandRoot, projectRoot, distRoot, emDefaultsRoot } = await stageBrand();
    try {
      await solidPng(path.join(projectRoot, 'config', 'icons', 'mac', 'tray.png'), 'green', 32);
      const before = sourceTree(projectRoot);

      const { resolveAndCopy } = require(path.join(__dirname, '..', '..', '..', 'dist', 'lib', 'sign-helpers', 'resolve-icons.js'));
      await resolveAndCopy({ config: {}, projectRoot, distRoot, emDefaultsRoot, brandRoot });

      assert.deepStrictEqual(sourceTree(projectRoot), before);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }));
});
