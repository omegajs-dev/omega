/**
 * `omega dev` asked to stop: the real verb in a process of its own over a staged
 * target, on a port of its own. It answers the signal's code, and its port and the
 * ports file siblings read go with it.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, start, verbEnv, timedOutOutput, freePort, SPAWN_TIMEOUT, VERB_TIMEOUT, VERB_CASE_TIMEOUT } = require('@omega.js/web/test');
const { isPortFree } = require('../../../dist/vendor/config/index.js');
const { webTarget, CLI_RUN } = require('../../lib/web-target.js');

describe('omega dev asked to stop', { skip: process.platform === 'win32' && 'no signal reaches a process on Windows' }, () => {
  test('ends its server, frees its port and answers 143', { timeout: VERB_CASE_TIMEOUT }, async (t) => {
    const dir = webTarget({}, 'omega-dev-stop-');
    const port = await freePort();
    const dev = start(process.execPath, [CLI_RUN, 'dev', '--no-https', `--port=${port}`], { cwd: dir, env: verbEnv({ OMEGA_SKIP_FRESHNESS: '1' }), detached: true, timeout: VERB_TIMEOUT });
    t.after(() => dev.end('SIGKILL'));
    await t.waitFor(async () => {
      const page = await fetch(`http://localhost:${port}/`).catch(() => null);
      assert.strictEqual(page?.status, 200, dev.output());
    }, { timeout: SPAWN_TIMEOUT, interval: 200 });
    // The boot's last step, after the server answers
    const portsFile = path.join(dir, '.temp', 'ports.json');
    await t.waitFor(() => assert.ok(fs.existsSync(portsFile), dev.output()), { timeout: SPAWN_TIMEOUT });

    dev.child.kill('SIGTERM');
    const { status, timedOut } = await dev.done;

    assert.strictEqual(timedOut, false, timedOutOutput('omega dev', VERB_TIMEOUT, dev.output()));
    assert.strictEqual(status, 143, dev.output());
    assert.strictEqual(await isPortFree(port), true, `port ${port} is still held`);
    assert.strictEqual(fs.existsSync(portsFile), false, 'siblings still read a server that is gone');
  });
});
