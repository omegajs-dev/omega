// Unit tests for closeChrome in src/test/browser.js, against a REAL headless
// Chrome (skipped where none is installed): a Chrome that cannot exit by itself
// is killed once its grace runs out, so no stop waits on it unbounded.

const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');

const { launchBrowser, closeChrome, chromeMissing, CLOSE_GRACE_MS } = require('../../../src/test/browser');

describe('close-chrome', { skip: chromeMissing(__dirname) }, () => {
  test('a Chrome that cannot answer its close is killed once the grace runs out', { timeout: 30000 }, async (t) => {
    const browser = await launchBrowser({ from: __dirname });
    const proc = browser.process();
    const exited = new Promise((resolve) => proc.once('exit', (code, signal) => resolve(signal)));
    // A stopped process answers no close and never exits until it is killed.
    t.after(() => { if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL'); });
    proc.kill('SIGSTOP');

    const started = Date.now();
    await closeChrome(browser);

    assert.ok(Date.now() - started < CLOSE_GRACE_MS + 5000, 'the close ends within its grace');
    assert.strictEqual(await exited, 'SIGKILL');
  });
});
