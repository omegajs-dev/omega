// The folder a Chrome makes in the system's temp folder to notice a second copy
// of itself: against a REAL headless Chrome (skipped where none is installed),
// it is gone once that Chrome has ended, however it ended, and no other
// Chrome's folder is touched.

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, alive, runOk, SPAWN_TIMEOUT } = require('@omega.js/devkit/test');

const BROWSER = path.join(__dirname, '..', '..', '..', 'src', 'test', 'browser.js');
const CHROME_LOCK = path.join(__dirname, '..', '..', '..', 'src', 'chrome-lock.js');
const { launchBrowser, closeChrome, chromeMissing, NO_LOCK_FOLDER } = require(BROWSER);
const { lockFolderOf } = require(CHROME_LOCK);

/**
 * Whether `folder` is a running Chrome's lock folder: it holds the socket itself, where
 * the profile holds only a link to it, so a reader answering any other folder fails.
 */
const holdsSocket = (folder) => fs.lstatSync(path.join(folder, 'SingletonSocket'), { throwIfNoEntry: false })?.isSocket() === true;

/** A Chrome from launchBrowser, its lock folder, and a promise of its exit; closed with the case if it still runs. */
async function launched(t) {
  const browser = await launchBrowser({ from: __dirname });
  const child = browser.process();
  const ended = new Promise((resolve) => child.once('exit', resolve));
  t.after(() => (child.exitCode === null && child.signalCode === null ? closeChrome(browser) : undefined));
  const folder = lockFolderOf(child);
  assert.ok(holdsSocket(folder), `${folder} is the running Chrome's lock folder, holding its socket`);
  return { browser, child, ended, folder };
}

/** Wait until `folder` is gone. */
const gone = (t, folder) => t.waitFor(() => assert.strictEqual(fs.existsSync(folder), false, `${folder} is still there`), { timeout: SPAWN_TIMEOUT });

describe('chrome-lock', { skip: chromeMissing(__dirname) || NO_LOCK_FOLDER }, () => {
  test('a Chrome from launchBrowser that is killed leaves no lock folder once it has ended', async (t) => {
    const { child, ended, folder } = await launched(t);

    child.kill('SIGKILL');
    await ended;
    await gone(t, folder);
  });

  test('a Chrome that cannot answer its close leaves no lock folder once closeChrome has killed it', async (t) => {
    const { browser, child, folder } = await launched(t);
    // A stopped process answers no close and never exits until it is killed.
    child.kill('SIGSTOP');

    t.mock.timers.enable({ apis: ['setTimeout'] });
    const closed = closeChrome(browser);
    t.mock.timers.tick(5000);
    await closed;
    t.mock.timers.reset();

    await gone(t, folder);
  });

  test('killing one Chrome leaves the other Chrome\'s lock folder alone', async (t) => {
    const first = await launched(t);
    const second = await launched(t);
    assert.notStrictEqual(first.folder, second.folder, 'each Chrome has a folder of its own');

    first.child.kill('SIGKILL');
    await first.ended;
    await gone(t, first.folder);
    assert.ok(holdsSocket(second.folder), `the running Chrome's folder ${second.folder} still holds its socket`);
  });

  test('a Node process that launches a Chrome and exits without closing it leaves no lock folder', async (t) => {
    // The child prints its Chrome's pid and folder, then exits with that Chrome still open.
    const script = `const fs = require('node:fs');
const path = require('node:path');
const { lockFolderOf } = require(${JSON.stringify(CHROME_LOCK)});
const holdsSocket = ${holdsSocket};
require(${JSON.stringify(BROWSER)}).launchBrowser({ from: ${JSON.stringify(__dirname)} }).then((browser) => {
  const child = browser.process();
  const folder = lockFolderOf(child);
  process.stdout.write(JSON.stringify({ pid: child.pid, folder, held: holdsSocket(folder) }) + '\\n');
  process.exit(0);
});
`;
    const { pid, folder, held } = JSON.parse(runOk(process.execPath, ['-e', script]).trim().split('\n').pop());
    // Whatever the child's exit did, this case starts no Chrome it leaves running.
    t.after(() => { if (alive(pid)) process.kill(pid, 'SIGKILL'); });
    assert.strictEqual(held, true, `${folder} was the running Chrome's lock folder, holding its socket`);

    await t.waitFor(() => assert.strictEqual(alive(pid), false, `Chrome ${pid} still runs`), { timeout: SPAWN_TIMEOUT });
    await gone(t, folder);
  });
});
