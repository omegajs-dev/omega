// Build-layer test for closeChrome, against a REAL Chromium: a Chrome that cannot
// exit by itself is killed once its grace runs out, so no stop waits on it unbounded.

const path = require('path');
const defineCases = require('@omega.js/devkit/test/define-cases');
const { loadPuppeteer, launchChrome, closeChrome, CLOSE_GRACE_MS } = require('../../runners/helpers.js');

const HARNESS_EXT = path.join(__dirname, '..', '..', 'harness', 'extension');

module.exports = defineCases({
  type: 'group',
  layer: 'build',
  description: 'closeChrome ends a Chrome within its grace',
  timeout: 30000,
  tests: [
    {
      name: 'a Chrome that cannot answer its close is killed once the grace runs out',
      run: async (ctx) => {
        const browser = await launchChrome(loadPuppeteer(), HARNESS_EXT);
        const proc = browser.process();
        const exited = new Promise((resolve) => proc.once('exit', (code, signal) => resolve(signal)));
        // A stopped process answers no close and never exits until it is killed.
        ctx.after(() => { if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL'); });
        proc.kill('SIGSTOP');

        const started = Date.now();
        await closeChrome(browser);

        ctx.expect(Date.now() - started).toBeLessThan(CLOSE_GRACE_MS + 5000);
        ctx.expect(await exited).toBe('SIGKILL');
      },
    },
  ],
});
