// Unit tests for src/chrome.js: which Chrome every omega program starts, where
// its puppeteer comes from, and the scan of puppeteer's download folder.
//
// The resolution runs for REAL against staged trees (a brand root declaring
// @omega.js/manager, a manager in its node_modules with a fixture puppeteer
// beside it, a download folder laid out as puppeteer writes one), each case with
// its own three and an env object of its own. One case alone starts a Chrome:
// the page case of a brand with a linked manager.

const assert = require('node:assert/strict');
const { describe, test, mkTmp, writeTree, runKitFixture, marked } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');
const jetpack = require('fs-jetpack');

const { resolveChrome, newestChromeForTesting, puppeteerRoot, resolvePuppeteer } = require('../../../src/chrome.js');
const { chromeMissing } = require('../../../src/test/browser.js');
const { stageBrand } = require('../../lib/_stage-brand.js');

// The executable inside one version folder, for each system, as puppeteer lays it out.
const EXECUTABLES = {
  'darwin-arm64': 'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
  'darwin-x64': 'chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
  linux: 'chrome-linux64/chrome',
  win32: 'chrome-win64/chrome.exe',
};
const HOST_EXECUTABLE = EXECUTABLES[process.platform] ?? EXECUTABLES[`${process.platform}-${process.arch}`];

/**
 * A folder of Chrome for Testing versions, as the scan reads one.
 * @param {Object<string, string>} versions - Version folder name to the one file in it
 * @returns {string}
 */
function versionsFolder(versions) {
  return writeTree(Object.fromEntries(Object.entries(versions).map(([version, file]) => [`${version}/${file}`, ''])), 'devkit-chrome-versions-');
}

/**
 * An env naming a puppeteer download folder of its own, holding this system's Chrome
 * for each version named, and nothing else of the machine.
 * @param {string[]} [versions] - Chrome versions, none when left off
 * @returns {{env: Object<string, string>, chromeOf: (version: string) => string}} The env, and a version's executable
 */
function downloads(versions = []) {
  const dir = mkTmp('devkit-chrome-downloads-');
  const chromeOf = (version) => path.join(dir, 'chrome', `host-${version}`, HOST_EXECUTABLE);
  for (const version of versions) jetpack.write(chromeOf(version), '');
  return { env: { PUPPETEER_CACHE_DIR: dir }, chromeOf };
}

/** A file standing in for a Chrome the machine's owner names. */
function ownChrome() {
  return path.join(writeTree({ 'my-chrome': '' }, 'devkit-chrome-own-'), 'my-chrome');
}

describe('chrome', () => {
  // ---- resolveChrome
  test('CHROME_PATH wins over the Chrome of the installed puppeteer', () => {
    const chrome = ownChrome();
    assert.strictEqual(resolveChrome({ from: stageBrand(), env: { ...downloads().env, CHROME_PATH: chrome } }), chrome);
  });

  test('a CHROME_PATH that names no file throws naming it, whatever else is installed', () => {
    const { env } = downloads(['150.0.7871.24']);
    assert.throws(() => resolveChrome({ from: stageBrand(), env: { ...env, CHROME_PATH: '/no/such/chrome' } }), { message: 'CHROME_PATH names no file: /no/such/chrome' });
  });

  test('the Chrome the installed puppeteer is made for wins over a newer one in the download folder', () => {
    const { env } = downloads(['999.0.0.0']);
    assert.strictEqual(resolveChrome({ from: path.join(stageBrand(), 'test', 'e2e'), env }), process.execPath);
  });

  test('a puppeteer whose Chrome is missing leaves the newest one in the download folder', () => {
    const { env, chromeOf } = downloads(['99.0.1234.5', '150.0.7871.24']);
    assert.strictEqual(resolveChrome({ from: stageBrand({ chrome: 'absent' }), env }), chromeOf('150.0.7871.24'));
  });

  test('with no puppeteer installed the download folder still answers', () => {
    const { env, chromeOf } = downloads(['150.0.7871.24']);
    assert.strictEqual(resolveChrome({ from: stageBrand({ puppeteer: 'absent' }), env }), chromeOf('150.0.7871.24'));
  });

  test('with no Chrome anywhere it throws naming both ways out', () => {
    const { env } = downloads();
    assert.throws(() => resolveChrome({ from: stageBrand({ puppeteer: 'absent' }), env }), {
      message: 'no Chrome is installed: run `npx puppeteer browsers install chrome`, or point CHROME_PATH at one',
    });
  });

  test('a puppeteer handed in answers with its own Chrome, never the one of the folder it was called from', () => {
    const chrome = ownChrome();
    assert.strictEqual(resolveChrome({ from: stageBrand(), puppeteer: { executablePath: () => chrome }, env: downloads().env }), chrome);
  });

  // ---- newestChromeForTesting
  test('macOS arm64 finds the binary inside the .app bundle', () => {
    const cacheDir = versionsFolder({ 'mac_arm-150.0.7871.24': EXECUTABLES['darwin-arm64'] });
    const found = newestChromeForTesting({ cacheDir, platform: 'darwin', arch: 'arm64' });
    assert.strictEqual(found, path.join(cacheDir, 'mac_arm-150.0.7871.24', 'chrome-mac-arm64', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'));
  });

  test('macOS x64 reads the intel bundle dir, not the arm one', () => {
    const cacheDir = versionsFolder({ 'mac-150.0.7871.24': EXECUTABLES['darwin-x64'] });
    assert.ok(newestChromeForTesting({ cacheDir, platform: 'darwin', arch: 'x64' }).includes('chrome-mac-x64'));
    assert.strictEqual(newestChromeForTesting({ cacheDir, platform: 'darwin', arch: 'arm64' }), null);
  });

  test('linux and windows each find their fixed executable', () => {
    const linux = versionsFolder({ 'linux-150.0.7871.24': EXECUTABLES.linux });
    assert.strictEqual(newestChromeForTesting({ cacheDir: linux, platform: 'linux', arch: 'x64' }), path.join(linux, 'linux-150.0.7871.24', 'chrome-linux64', 'chrome'));

    const win = versionsFolder({ 'win64-150.0.7871.24': EXECUTABLES.win32 });
    assert.strictEqual(newestChromeForTesting({ cacheDir: win, platform: 'win32', arch: 'x64' }), path.join(win, 'win64-150.0.7871.24', 'chrome-win64', 'chrome.exe'));
  });

  test('the highest version wins, by number and not by string sort', () => {
    const cacheDir = versionsFolder({
      'mac_arm-99.0.1234.5': EXECUTABLES['darwin-arm64'],
      'mac_arm-150.0.7871.24': EXECUTABLES['darwin-arm64'],
      'mac_arm-150.0.7871.9': EXECUTABLES['darwin-arm64'],
    });
    assert.ok(newestChromeForTesting({ cacheDir, platform: 'darwin', arch: 'arm64' }).includes('mac_arm-150.0.7871.24'));
  });

  test('a version folder that holds no executable for this platform is skipped', () => {
    const cacheDir = versionsFolder({
      'mac_arm-150.0.7871.24': 'chrome-mac-arm64/Google Chrome for Testing.app/Contents/Info.plist',
      'mac_arm-149.0.7827.22': EXECUTABLES['darwin-arm64'],
    });
    assert.ok(newestChromeForTesting({ cacheDir, platform: 'darwin', arch: 'arm64' }).includes('mac_arm-149.0.7827.22'));
  });

  test('an empty or absent folder answers null', () => {
    assert.strictEqual(newestChromeForTesting({ cacheDir: versionsFolder({}), platform: 'darwin', arch: 'arm64' }), null);
    assert.strictEqual(newestChromeForTesting({ cacheDir: '/no/such/cache', platform: 'linux', arch: 'x64' }), null);
  });

  // ---- puppeteerRoot
  test('the walk stops at the nearest manifest declaring @omega.js/manager', () => {
    const root = stageBrand();
    // A target sits between the lane and the brand root, with its own manifest
    jetpack.write(path.join(root, 'targets', 'web', 'package.json'), JSON.stringify({ name: 'web' }));
    jetpack.write(path.join(root, 'targets', 'web', 'test', 'e2e', 'run.js'), '');

    assert.strictEqual(puppeteerRoot(path.join(root, 'test', 'e2e')), root);
    assert.strictEqual(puppeteerRoot(path.join(root, 'targets', 'web', 'test', 'e2e')), root, 'a target\'s manifest is not the brand root');
  });

  test('with no manager declared anywhere, the NEAREST manifest answers, never the outermost', () => {
    const dir = mkTmp('devkit-chrome-');
    jetpack.write(path.join(dir, 'package.json'), JSON.stringify({ name: 'monorepo', workspaces: ['packages/*'] }));
    const pkgDir = path.join(dir, 'packages', 'devkit');
    jetpack.write(path.join(pkgDir, 'package.json'), JSON.stringify({ name: '@omega.js/devkit' }));

    // Resolution only needs a starting point node can climb FROM: the nearest
    // manifest reaches every install above it, while the outermost would skip a
    // nearer copy a nested install deliberately put there.
    assert.strictEqual(puppeteerRoot(pkgDir), pkgDir);
    assert.strictEqual(puppeteerRoot(path.join(pkgDir, 'test', 'deep')), pkgDir, 'a dir with no manifest of its own climbs to it');
    assert.strictEqual(puppeteerRoot(dir), dir, 'at the outermost, the outermost IS the nearest');
  });

  test('a DECLARING ancestor still wins over the nearer non-declaring one', () => {
    const root = stageBrand();
    const targetDir = path.join(root, 'targets', 'web');
    jetpack.write(path.join(targetDir, 'package.json'), JSON.stringify({ name: 'web' }));

    // The brand root declares the manager; the target manifest between them does
    // not, and must not capture the walk.
    assert.strictEqual(puppeteerRoot(targetDir), root);
  });

  test('an unreadable manifest is walked past, never read as a brand root', () => {
    const root = stageBrand();
    jetpack.write(path.join(root, 'targets', 'web', 'package.json'), '{ not json');

    assert.strictEqual(puppeteerRoot(path.join(root, 'targets', 'web')), root);
  });

  test('inside this monorepo the walk stops at the nearest package (no brand above it)', () => {
    // No manifest here declares @omega.js/manager, so the fallback answers: this
    // package. Node climbs from there to the root install that hoisted puppeteer.
    assert.strictEqual(puppeteerRoot(__dirname), path.resolve(__dirname, '..', '..', '..'));
  });

  // ---- resolvePuppeteer
  test('resolvePuppeteer loads the puppeteer beside the brand\'s manager from a lane deep inside the brand', () => {
    const puppeteer = resolvePuppeteer(path.join(stageBrand(), 'test', 'e2e'));
    assert.strictEqual(typeof puppeteer.launch, 'function');
    assert.strictEqual(puppeteer.executablePath(), process.execPath);
  });

  test('a manager with a puppeteer of its own inside loads that one, never the brand\'s', () => {
    const root = stageBrand({ puppeteer: 'nested' });
    assert.strictEqual(resolvePuppeteer(root), require(path.join(root, 'node_modules', '@omega.js', 'manager', 'node_modules', 'puppeteer')));
  });

  test('a linked manager answers every asker with the puppeteer beside its real folder', () => {
    const root = stageBrand({ manager: 'linked' });
    const { env } = downloads();

    assert.strictEqual(resolvePuppeteer(root).executablePath(), process.execPath);
    assert.strictEqual(resolveChrome({ from: root, env }), process.execPath);
    assert.strictEqual(chromeMissing(root, { env }), false);
  });

  test('a page case in a brand with a linked manager runs in a real Chrome, never skipped', { skip: chromeMissing(__dirname) }, () => {
    const root = stageBrand({ manager: 'linked', puppeteer: 'real' });
    jetpack.write(path.join(root, 'test', 'page.test.js'), `
const door = require(${JSON.stringify(require.resolve('@omega.js/devkit/test'))});
const { createCasePage } = require(${JSON.stringify(require.resolve('@omega.js/devkit/test/case-page'))});
const { skipMissingApp } = require(${JSON.stringify(require.resolve('@omega.js/devkit/test/missing-app'))});
const casePage = createCasePage({ bundle: async () => ({ code: '', sourced: (stack) => stack }) });

skipMissingApp(door).test('opens a page', async () => {
  const { call } = await casePage({ url: 'https://shop.test/pricing' });
  if (await call(() => location.href) !== 'https://shop.test/pricing') throw new Error('not in its page');
});
`);

    const { output } = runKitFixture(root);

    assert.ok(marked(output, '✓', 'opens a page'), output);
  });

  test('a brand whose manager is not installed is told so at its root, whatever puppeteer it has', () => {
    const root = stageBrand({ manager: 'absent' });
    const reason = chromeMissing(root, { env: downloads().env });

    assert.match(reason, /@omega\.js\/manager/);
    assert.match(reason, /npm install/);
    assert.ok(reason.includes(root), reason);
  });

  test('a linked manager with no puppeteer names the folder it really stands in, the one to install at', () => {
    const root = stageBrand({ manager: 'linked', puppeteer: 'absent' });
    const reason = chromeMissing(root, { env: downloads().env });

    assert.match(reason, /puppeteer/);
    assert.match(reason, /npm install/);
    assert.ok(reason.includes(fs.realpathSync(path.join(root, 'node_modules', '@omega.js', 'manager'))), reason);
  });

  test('a manager in the brand\'s own node_modules with no puppeteer names the brand\'s root, never a folder inside node_modules', () => {
    const root = stageBrand({ puppeteer: 'absent' });
    const reason = chromeMissing(root, { env: downloads().env });

    assert.match(reason, /puppeteer is not installed/);
    assert.match(reason, /npm install/);
    assert.ok(reason.includes(root), reason);
    assert.ok(!reason.includes(path.join(root, 'node_modules')), reason);
  });

  test('a puppeteer whose own Chrome is missing still loads, so a Chrome named elsewhere can be driven', () => {
    assert.strictEqual(typeof resolvePuppeteer(stageBrand({ chrome: 'absent' })).launch, 'function');
  });
});
