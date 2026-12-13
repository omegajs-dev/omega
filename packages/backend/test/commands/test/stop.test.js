/**
 * `omega test` on a backend target, stopped by SIGKILL mid-run: the kit runner
 * the verb started, and that runner's suite worker, end with it. The verb runs
 * in a scratch custom-server target, which boots no emulator, so a SIGKILL
 * leaves no emulator behind.
 */
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, alive, pidIn, SPAWN_TIMEOUT } = require('@omega.js/backend/test');
const { backendTarget, startVerb } = require('../../lib/_backend-target.js');

// The target's checks and stage, then the runner's start.
const HOLD_TIMEOUT = SPAWN_TIMEOUT * 2;

// A suite that names, at the target root, the kit runner and the worker it runs under, then holds until it is ended.
// It runs in Node's test child of a kit worker, so the runner is that worker's parent.
const HOLD_SUITE = `const fs = require('node:fs');
const path = require('node:path');
const { test, parentPid } = require('@omega.js/backend/test');

const ROOT = path.join(__dirname, '..', '..');

test('hold', async () => {
  fs.writeFileSync(path.join(ROOT, 'runner.pid'), String(parentPid(process.ppid)));
  fs.writeFileSync(path.join(ROOT, 'worker.pid'), String(process.ppid));
  await new Promise((resolve) => setTimeout(resolve, 100000));
});
`;

describe('omega test on a backend target', () => {
  test('a SIGKILL to the verb mid-run ends the kit runner it started, and the runner\'s worker', { skip: process.platform === 'win32' && 'no process groups on Windows', timeout: HOLD_TIMEOUT * 2 }, async (t) => {
    const dir = backendTarget({ 'test/hold/hold.test.js': HOLD_SUITE }, { custom: true });
    const verb = startVerb(dir, ['test/hold'], { timeout: HOLD_TIMEOUT });
    const pids = () => [pidIn(path.join(dir, 'runner.pid')), pidIn(path.join(dir, 'worker.pid'))];
    t.after(async () => {
      for (const pid of pids()) if (pid > 0 && alive(pid)) process.kill(pid, 'SIGKILL');
      await verb.end();
    });

    await t.waitFor(() => assert.ok(pids().every((pid) => pid > 0), `the hold suite started\n${verb.output()}`), { timeout: HOLD_TIMEOUT, interval: 100 });
    const [runner, worker] = pids();
    verb.child.kill('SIGKILL');
    await verb.done;

    await t.waitFor(() => {
      assert.strictEqual(alive(runner), false, 'the kit runner ended with the verb');
      assert.strictEqual(alive(worker), false, 'the suite\'s worker ended with the run');
    }, { timeout: 30000, interval: 100 });
  });
});
