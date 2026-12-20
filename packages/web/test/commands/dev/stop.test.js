/**
 * `omega dev` asked to stop: the real verb in a process of its own over a staged
 * target, on a port of its own. It answers the signal's code, and its port and the
 * ports file siblings read go with it.
 */
const fs = require('node:fs');
const assert = require('node:assert/strict');
const { describe, test, timedOutOutput, VERB_TIMEOUT, VERB_CASE_TIMEOUT } = require('@omega.js/web/test');
const { isPortFree } = require('../../../dist/vendor/config/index.js');
const { startDevRun } = require('../../lib/dev-run.js');

describe('omega dev asked to stop', { skip: process.platform === 'win32' && 'no signal reaches a process on Windows' }, () => {
  test('ends its server, frees its port and answers 143', { timeout: VERB_CASE_TIMEOUT }, async (t) => {
    const { port, portsFile, dev } = await startDevRun(t, {});

    dev.child.kill('SIGTERM');
    const { status, timedOut } = await dev.done;

    assert.strictEqual(timedOut, false, timedOutOutput('omega dev', VERB_TIMEOUT, dev.output()));
    assert.strictEqual(status, 143, dev.output());
    assert.strictEqual(await isPortFree(port), true, `port ${port} is still held`);
    assert.strictEqual(fs.existsSync(portsFile), false, 'siblings still read a server that is gone');
  });
});
