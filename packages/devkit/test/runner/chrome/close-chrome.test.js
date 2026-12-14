// Unit tests for closeChrome in src/test/browser.js, against a REAL headless
// Chrome (skipped where none is installed): a Chrome that cannot exit by itself
// is killed once its grace runs out, so no stop waits on it unbounded.

const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');

const { launchBrowser, closeChrome, chromeMissing } = require('../../../src/test/browser');

describe('close-chrome', { skip: chromeMissing(__dirname) }, () => {
  test('a Chrome that cannot answer its close is killed once the grace runs out', async (t) => {
    const browser = await launchBrowser({ from: __dirname });
    const proc = browser.process();
    const exited = new Promise((resolve) => proc.once('exit', (code, signal) => resolve(signal)));
    // A stopped process answers no close and never exits until it is killed.
    t.after(() => { if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL'); });
    proc.kill('SIGSTOP');

    const kill = t.mock.method(proc, 'kill');
    const kills = () => kill.mock.calls.map((call) => call.arguments);
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const closed = closeChrome(browser);

    t.mock.timers.tick(4999);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepStrictEqual(kills(), [], 'the Chrome has its whole five seconds to exit by itself');

    t.mock.timers.tick(1);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepStrictEqual(kills(), [['SIGKILL']], 'and no longer');
    assert.strictEqual(await exited, 'SIGKILL', 'only that kill can end a stopped Chrome');
    await closed;
  });
});
