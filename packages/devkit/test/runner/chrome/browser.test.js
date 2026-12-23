// Unit tests for src/test/browser.js: what a lane's Chrome is launched with, and
// why a lane has none. Which puppeteer and which Chrome it gets is chrome.test.js.
//
// The reasons run for REAL against staged brand roots. The launch cases start a
// real headless Chrome, and skip where none is installed.

const assert = require('node:assert/strict');
const { describe, test, mkTmp, ownEnv, SPAWN_TIMEOUT } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');

const { resolveChrome, resolvePuppeteer } = require('../../../src/chrome.js');
const { readProcessTable } = require('../../../src/process-tree.js');
const { launchBrowser, closeChrome, chromeMissing, LAUNCH_ARGS } = require('../../../src/test/browser.js');
const { NO_RECORDED_TOOLS } = require('../../../src/test/recorded-tools.js');
const { stageBrand } = require('../../lib/_stage-brand.js');

/**
 * A Chrome launchBrowser started, closed with the case. The case's signal ends
 * one whose launch never answers, which hands no browser to close.
 * @returns {Promise<{page: object, args: string[], pid: number}>} A page in it, the arguments its process was started with, and its pid
 */
async function launched(t, options) {
  const browser = await launchBrowser({ ...options, signal: t.signal });
  t.after(() => closeChrome(browser));
  return { page: await browser.newPage(), args: browser.process().spawnargs, pid: browser.process().pid };
}

// The skip of a case about what a crashed Chrome writes out: only Linux has the setting.
const NO_CORE_FILTER = !fs.existsSync('/proc/self/coredump_filter') && 'this system has no /proc/self/coredump_filter';

describe('browser', () => {
  // ---- chromeMissing
  test('chromeMissing is false where a Chrome resolves, and the reason where none does', () => {
    const env = { PUPPETEER_CACHE_DIR: mkTmp('devkit-browser-downloads-') };
    assert.strictEqual(chromeMissing(stageBrand(), { env }), false);
    assert.match(chromeMissing(stageBrand({ chrome: 'absent' }), { env }), /no Chrome is installed/);
  });

  test('chromeMissing names a missing puppeteer even where a Chrome is named, since a lane drives it through puppeteer', () => {
    const root = stageBrand({ puppeteer: 'absent' });
    assert.match(chromeMissing(root, { env: { CHROME_PATH: process.execPath } }), /puppeteer is not installed at /);
  });

  // ---- launchBrowser
  test('launchBrowser starts the Chrome CHROME_PATH names in its env, so one that names no file is refused', async (t) => {
    await assert.rejects(launched(t, { from: __dirname, env: ownEnv({ CHROME_PATH: '/no/such/chrome' }) }), { message: /CHROME_PATH names no file: \/no\/such\/chrome/ });
  });

  test('a Chrome that never answers over a pipe is ended at the start limit, naming it', { skip: NO_RECORDED_TOOLS }, async (t) => {
    // A program that starts and says nothing, as a Chrome stuck at its own start does
    const stuck = path.join(mkTmp('devkit-browser-stuck-'), 'stuck-chrome');
    fs.writeFileSync(stuck, `#!${process.execPath}\nsetInterval(() => {}, 1000);\n`, { mode: 0o755 });

    await assert.rejects(launched(t, { from: __dirname, executablePath: stuck, pipe: true, timeout: 2000 }), ({ message }) => {
      assert.match(message, /did not start within 2/);
      assert.ok(message.includes(stuck), message);
      return true;
    });
    await t.waitFor(() => assert.deepStrictEqual(readProcessTable().filter(({ command }) => command.includes(stuck)), []), { timeout: SPAWN_TIMEOUT });
  });

  describe('launchBrowser', { skip: chromeMissing(__dirname) }, () => {
    test('a Chrome that started over a pipe is still running and answering once the start limit has passed', async (t) => {
      const timeout = 30000;
      // The case moves the clock past the limit: only a timer the launch left behind can end this Chrome
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const { page } = await launched(t, { from: __dirname, pipe: true, timeout });
      t.mock.timers.tick(timeout + 1);
      t.mock.timers.reset();

      assert.strictEqual(await page.evaluate(() => 6 * 7), 42);
    });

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
        // The caller's own Chrome is started whatever CHROME_PATH names
        executablePath: resolveChrome({ from: root }),
        env: ownEnv({ CHROME_PATH: '/no/such/chrome' }),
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
