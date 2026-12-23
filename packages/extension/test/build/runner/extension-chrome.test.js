/**
 * `extension()` opens Chrome once per suite file and closes it at the file's
 * end, pass or fail, and keeps a page it handed out in front. Node-side boot
 * files on a scratch built target, one passing, one failing and one opening a
 * tab from the worker, run once by the real `omega test`; the first two record
 * the pid of the Chrome each page lives in. The launch itself is devkit's
 * `launchBrowser`, checked on a real Chrome with a probe extension, and the
 * harness extension's launch carries its fact's switches, its folder the one
 * the harness launcher holds and the run's facts name.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const {
  describe, test, before, mkTmp, writeTree, alive, ownEnv, marked, fileBlock, SPAWN_TIMEOUT, VERB_TIMEOUT, VERB_CASE_TIMEOUT,
} = require('@omega.js/extension/test');
const { launchChrome, loadPuppeteer } = require('../../../dist/test/runners/helpers.js');
const { OFFLINE_ARGS } = require('../../../dist/vendor/devkit/test/offline-args.js');
const { launchHarness, HARNESS_DIR } = require('../../../dist/test/runners/chromium.js');
const { closeChrome, chromeMissing, LAUNCH_ARGS } = require('../../../dist/vendor/devkit/test/browser.js');
const { readRunFacts } = require('../../../dist/vendor/devkit/test/run-facts.js');
const { extensionTarget, runVerb } = require('../../lib/_extension-target.js');

// The env var naming the record each fixture case appends to.
const RECORD_ENV = 'EXTENSION_CHROME_RECORD';

/**
 * A boot file whose every case opens a page through `extension()` and records
 * `{ file, pid }`, the pid of that page's Chrome; `fails` fails each case after.
 * @param {string} file - The name its records carry
 * @param {string[]} names - Its case names
 * @param {boolean} fails - Whether each case fails once it has recorded
 * @returns {string}
 */
const chromeSuite = (file, names, fails) => `const fs = require('node:fs');
const assert = require('node:assert/strict');
const { test, extension } = require('@omega.js/extension/test');

${names.map((name) => `test(${JSON.stringify(name)}, async () => {
  const { page } = await extension();
  const tab = await page();
  fs.appendFileSync(process.env.${RECORD_ENV}, JSON.stringify({ file: ${JSON.stringify(file)}, pid: tab.browser().process().pid }) + '\\n');
  ${fails ? "assert.fail('this file fails');" : ''}
});`).join('\n\n')}
`;

// The case of FRONT_SUITE: a page it was handed is still the visible tab once
// the extension opens a tab of its own, as a fresh install opens its brand's page.
const FRONT_CASE = 'a handed page stays visible after the extension opens a tab';
const FRONT_SUITE = `const assert = require('node:assert/strict');
const { test, extension, evaluateInWorker } = require('@omega.js/extension/test');

test(${JSON.stringify(FRONT_CASE)}, async (t) => {
  const { id, page, worker } = await extension();
  const tab = await page();
  const opened = await evaluateInWorker(await worker(), id, "chrome.tabs.create({ url: 'about:blank' }).then((created) => created.id)");
  assert.ok(Number.isInteger(opened), String(opened));
  await t.waitFor(async () => assert.strictEqual(await tab.evaluate(() => document.visibilityState), 'visible'), { timeout: 5000 });
});
`;

/**
 * The real puppeteer, every Chrome it starts ended with the case. The case's signal does it:
 * a launch that is refused, or that a Chrome stuck at its start never answers, hands no browser to close.
 * @param {object} t - The case
 * @returns {{puppeteer: object, running: () => boolean[]}} What launchChrome takes, and whether each Chrome it started still runs
 */
function casePuppeteer(t) {
  const { launch, executablePath } = loadPuppeteer();
  const started = [];
  return {
    puppeteer: {
      executablePath,
      launch: async (options) => {
        // The launch's own signal is its start limit's
        const signal = AbortSignal.any([t.signal, options.signal].filter(Boolean));
        const browser = await launch({ ...options, signal });
        started.push(browser);
        return browser;
      },
    },
    running: () => started.map((browser) => alive(browser.process().pid)),
  };
}

describe('the Chrome every layer launches', { skip: chromeMissing(__dirname) }, () => {
  test('is launchBrowser\'s: its lane args, the unpacked extension loaded, and no command limit of puppeteer\'s own', async (t) => {
    const dir = writeTree({
      'manifest.json': JSON.stringify({ manifest_version: 3, name: 'Launch probe', version: '1.0.0', background: { service_worker: 'worker.js' } }),
      'worker.js': '',
    }, 'extension-chrome-launch-');
    const browser = await launchChrome(casePuppeteer(t).puppeteer, dir);
    t.after(() => closeChrome(browser));

    const args = browser.process().spawnargs;
    assert.deepStrictEqual(LAUNCH_ARGS.filter((arg) => !args.includes(arg)), [], args.join(' '));
    const worker = await browser.waitForTarget((target) => target.type() === 'service_worker' && target.url().endsWith('/worker.js'), { timeout: SPAWN_TIMEOUT });
    assert.match(worker.url(), /^chrome-extension:\/\//, 'the worker is the unpacked extension\'s');
    const session = await (await browser.newPage()).createCDPSession();
    assert.strictEqual(session.connection().timeout, 0, 'puppeteer ends no command of its own, so a case ends at its own limit');
  });

  test('an extension Chrome refuses fails the launch with its folder and Chrome\'s reason, and its Chrome is closed', async (t) => {
    const dir = writeTree({
      'manifest.json': JSON.stringify({ manifest_version: 3, name: 'Refused probe', version: '1.0.0', background: { service_worker: 'no-such-worker.js' } }),
    }, 'extension-chrome-refused-');
    const { puppeteer, running } = casePuppeteer(t);

    await assert.rejects(launchChrome(puppeteer, dir), ({ message }) => {
      assert.ok(message.startsWith(`Chrome did not load the extension at ${dir}: `), message);
      // Chrome's own words for a worker it cannot read, which name no file
      assert.match(message, /background script/);
      return true;
    });
    assert.deepStrictEqual(running(), [false]);
  });

  test('the harness Chrome of a normal run launches with the offline switch', async (t) => {
    const { browser } = await launchHarness(casePuppeteer(t).puppeteer, { dir: HARNESS_DIR, args: OFFLINE_ARGS });
    t.after(() => closeChrome(browser));

    const args = browser.process().spawnargs;
    assert.ok(args.includes('--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost'), args.join(' '));
  });
});

describe('the Chrome a run names', () => {
  test('launchChrome refuses a CHROME_PATH that names no file, and starts no other Chrome', async (t) => {
    const env = ownEnv({ CHROME_PATH: '/no/such/chrome' });
    await assert.rejects(launchChrome(casePuppeteer(t).puppeteer, mkTmp('extension-chrome-named-'), [], { env }), { message: 'CHROME_PATH names no file: /no/such/chrome' });
  });
});

describe('the harness extension of a run', () => {
  test('the run\'s facts name the folder the harness launcher holds, so the background and view layers load it', () => {
    assert.strictEqual(readRunFacts().harness.dir, HARNESS_DIR);
  });
});

describe('extension() on a built target', () => {
  let run = null;
  let records = [];

  before(async () => {
    const record = path.join(mkTmp('extension-chrome-record-'), 'record');
    const dir = extensionTarget({
      'test/chrome-passes.test.js': chromeSuite('passes', ['opens a first page', 'opens a second page'], false),
      'test/chrome-fails.test.js': chromeSuite('fails', ['opens a page and fails'], true),
      'test/chrome-front.test.js': FRONT_SUITE,
    }, { built: true });
    run = await runVerb(dir, ['test/chrome-passes.test.js', 'test/chrome-fails.test.js', 'test/chrome-front.test.js'], { env: { [RECORD_ENV]: record }, timeout: VERB_TIMEOUT });
    records = fs.existsSync(record) ? fs.readFileSync(record, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : [];
  }, { timeout: VERB_CASE_TIMEOUT });

  const pidsOf = (file) => records.filter((entry) => entry.file === file).map((entry) => entry.pid);

  test('the run ends on its own, the passing file green and the failing one red', () => {
    assert.strictEqual(run.timedOut, false, run.output);
    assert.strictEqual(run.status, 1, run.output);
    const passes = fileBlock(run.output, 'test/chrome-passes.test.js');
    assert.ok(marked(passes, '✓', 'opens a first page'), run.output);
    assert.ok(marked(passes, '✓', 'opens a second page'), run.output);
    assert.ok(marked(fileBlock(run.output, 'test/chrome-fails.test.js'), '✗', 'opens a page and fails'), run.output);
  });

  test('Chrome opens once for a file: every case of it reaches the same Chrome', () => {
    const pids = pidsOf('passes');
    assert.strictEqual(pids.length, 2, run.output);
    assert.strictEqual(pids[0], pids[1], run.output);
  });

  test('Chrome is closed at the end of a file that passed', () => {
    const [pid] = pidsOf('passes');
    assert.ok(Number.isInteger(pid), run.output);
    assert.strictEqual(alive(pid), false, `Chrome ${pid} still runs`);
  });

  test('a page extension() handed out stays in front of a tab the extension opens itself', () => {
    assert.ok(marked(fileBlock(run.output, 'test/chrome-front.test.js'), '✓', FRONT_CASE), run.output);
  });

  test('Chrome is closed at the end of a file that failed', () => {
    const [pid] = pidsOf('fails');
    assert.ok(Number.isInteger(pid), run.output);
    assert.strictEqual(alive(pid), false, `Chrome ${pid} still runs`);
  });
});
