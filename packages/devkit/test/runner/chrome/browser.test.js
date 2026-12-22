// Unit tests for src/test/browser.js: where a lane's puppeteer comes from,
// and what it is launched with.
//
// The resolution runs for REAL against staged trees (a brand root declaring
// @omega.js/manager, a fixture puppeteer in its node_modules), because the
// whole point of the module is which directory node resolves from. The launch
// cases start a real headless Chrome, and skip where none is installed.

const assert = require('node:assert/strict');
const { describe, test, mkTmp } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');
const jetpack = require('fs-jetpack');

const { resolvePackageDir } = require('../../../src/local.js');
const { launchBrowser, closeChrome, resolvePuppeteer, chromeMissing, puppeteerRoot, LAUNCH_ARGS } = require('../../../src/test/browser.js');

/**
 * A brand root: package.json declaring @omega.js/manager, a target dir a lane
 * could run from, and in its node_modules a fixture puppeteer ('installed'),
 * this repo's own ('real') or none ('absent').
 */
function stageBrand({ manager = true, puppeteer = 'installed', chrome = 'present' } = {}) {
  const root = path.join(mkTmp('devkit-browser-'), 'brand');
  jetpack.write(path.join(root, 'package.json'), JSON.stringify({
    name: 'fixture-brand',
    private: true,
    ...(manager ? { devDependencies: { '@omega.js/manager': '*' } } : {}),
  }));
  jetpack.write(path.join(root, 'test', 'e2e', 'run.js'), '');

  if (puppeteer === 'installed') {
    const chromePath = chrome === 'present' ? process.execPath : path.join(root, 'no-such-chrome');
    jetpack.write(path.join(root, 'node_modules', 'puppeteer', 'package.json'), JSON.stringify({ name: 'puppeteer', version: '24.0.0', main: 'index.js' }));
    jetpack.write(path.join(root, 'node_modules', 'puppeteer', 'index.js'),
      `module.exports = { executablePath: () => ${JSON.stringify(chromePath)}, launch() {} };\n`);
  }
  if (puppeteer === 'real') {
    jetpack.symlink(resolvePackageDir('puppeteer', __dirname), path.join(root, 'node_modules', 'puppeteer'));
  }

  return root;
}

/**
 * A Chrome launchBrowser started, closed with the case.
 * @returns {Promise<{page: object, args: string[], pid: number}>} A page in it, the arguments its process was started with, and its pid
 */
async function launched(t, options) {
  const browser = await launchBrowser(options);
  t.after(() => closeChrome(browser));
  return { page: await browser.newPage(), args: browser.process().spawnargs, pid: browser.process().pid };
}

// The skip of a case about what a crashed Chrome writes out: only Linux has the setting.
const NO_CORE_FILTER = !fs.existsSync('/proc/self/coredump_filter') && 'this system has no /proc/self/coredump_filter';

describe('browser', () => {
  // ---- puppeteerRoot
  test('the walk stops at the nearest manifest declaring @omega.js/manager', () => {
    const root = stageBrand();
    // A target sits between the lane and the brand root, with its own manifest
    jetpack.write(path.join(root, 'targets', 'web', 'package.json'), JSON.stringify({ name: 'web' }));
    jetpack.write(path.join(root, 'targets', 'web', 'test', 'e2e', 'run.js'), '');

    assert.strictEqual(puppeteerRoot(path.join(root, 'test', 'e2e')), root);
    assert.strictEqual(puppeteerRoot(path.join(root, 'targets', 'web', 'test', 'e2e')), root, 'a target target-root manifest is not the brand root');
  });

  test('with no manager declared anywhere, the NEAREST manifest answers, never the outermost', () => {
    const dir = mkTmp('devkit-browser-');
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
  test('resolvePuppeteer loads the brand root\'s puppeteer from a lane deep inside it', () => {
    const root = stageBrand();
    const puppeteer = resolvePuppeteer(path.join(root, 'test', 'e2e'));
    assert.strictEqual(typeof puppeteer.launch, 'function');
    assert.strictEqual(puppeteer.executablePath(), process.execPath);
  });

  test('a brand root with no puppeteer installed throws, naming the root and the carrier', () => {
    const root = stageBrand({ puppeteer: 'absent' });
    assert.throws(() => resolvePuppeteer(root), { message: new RegExp(`puppeteer is not installed at ${root}`) });
    assert.throws(() => resolvePuppeteer(root), { message: /@omega\.js\/manager carries it/ });
  });

  test('an installed puppeteer whose Chrome is missing throws the install line', () => {
    const root = stageBrand({ chrome: 'absent' });
    assert.throws(() => resolvePuppeteer(root), { message: /Chrome is not installed at .*no-such-chrome/ });
    assert.throws(() => resolvePuppeteer(root), { message: /puppeteer browsers install chrome/ });
  });

  // ---- chromeMissing
  test('chromeMissing is false where Chrome resolves, and the reason where it does not', () => {
    assert.strictEqual(chromeMissing(stageBrand()), false);
    assert.match(chromeMissing(stageBrand({ chrome: 'absent' })), /Chrome is not installed at .*no-such-chrome/);
  });

  // ---- launchBrowser
  describe('launchBrowser', { skip: chromeMissing(__dirname) }, () => {
    test('runs headless with the lane args, resolved from the brand root', async (t) => {
      // A scratch brand has no install above it, so the Chrome that starts is the brand's own puppeteer's
      const { page, args } = await launched(t, { from: path.join(stageBrand({ puppeteer: 'real' }), 'test', 'e2e') });

      assert.ok(args.includes('--headless=new'), args.join(' '));
      assert.deepStrictEqual(LAUNCH_ARGS.filter((arg) => !args.includes(arg)), [], args.join(' '));
      const session = await page.createCDPSession();
      assert.strictEqual(session.connection().timeout, 0, 'puppeteer ends no command of its own, so a case ends at its own limit');
    });

    test('extra args append to the lane args, and other launch options pass through', async (t) => {
      const root = stageBrand({ puppeteer: 'real' });
      const extra = '--host-resolver-rules=MAP * ~NOTFOUND';
      const { page, args } = await launched(t, {
        from: root,
        args: [extra],
        headless: 'shell',
        // puppeteer looks for a Chrome of its own for this mode, so the case names the one installed
        executablePath: resolvePuppeteer(root).executablePath(),
        defaultViewport: { width: 321, height: 200 },
      });

      assert.deepStrictEqual(args.filter((arg) => arg.startsWith('--headless')), ['--headless'], 'an explicit headless mode wins over the default');
      assert.deepStrictEqual(args.slice(args.indexOf(extra) - LAUNCH_ARGS.length, args.indexOf(extra)), LAUNCH_ARGS, args.join(' '));
      assert.strictEqual(await page.evaluate(() => window.innerWidth), 321);
    });

    test('a puppeteer handed in skips resolution entirely (the lane owns its own driver)', async (t) => {
      const { args } = await launched(t, { from: '/nowhere-at-all', puppeteer: resolvePuppeteer(__dirname) });

      assert.deepStrictEqual(LAUNCH_ARGS.filter((arg) => !args.includes(arg)), [], args.join(' '));
    });

    test('a launched Chrome writes no memory to its core, so a crashed page is reported at once', { skip: NO_CORE_FILTER }, async (t) => {
      const { pid } = await launched(t, { from: __dirname });

      assert.strictEqual(fs.readFileSync(`/proc/${pid}/coredump_filter`, 'utf8').trim(), '00000000');
    });
  });
});
