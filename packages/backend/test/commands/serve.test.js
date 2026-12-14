/**
 * Test: `omega serve` ends whole, whatever ends it. The real verb in a process
 * of its own over a scratch target, with a stand-in `firebase` and `nodemon` on
 * PATH; the HTTPS proxy is the real one where the machine has mkcert.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, start, alive, pidIn, mkTmp, freePort, SPAWN_TIMEOUT } = require('@omega.js/backend/test');
const { isPortFree } = require('@omega.js/backend/config');
const { backendTarget, childEnv } = require('../lib/_backend-target.js');

const CLI_RUN = require.resolve('../../dist/cli/run.js');

// The server: it names its pid and stays up until the file `crash` is there.
const FIREBASE = `#!/bin/sh
[ "$1" = "serve" ] || exit 0
echo $$ > server.pid
while [ ! -e crash ]; do sleep 0.05; done
exit 7
`;

// The watcher: it names its pid where the case says, since it runs in the package's own folder.
const NODEMON = `#!/bin/sh
echo $$ > "$WATCHER_PID"
exec sleep 1000
`;

/**
 * Start the verb and wait until its server and its watcher are up.
 * @param {object} t - The case; its end ends whatever of the run is left
 * @returns {Promise<{run: object, at: function(string): string, pids: number[], port: number}>} The verb, a path in its target, the two pids and the public port
 */
async function serving(t) {
  const dir = backendTarget();
  const bin = mkTmp('omega-serve-bin-');
  for (const [name, body] of [['firebase', FIREBASE], ['nodemon', NODEMON]]) fs.writeFileSync(path.join(bin, name), body, { mode: 0o755 });

  const at = (name) => path.join(dir, name);
  const port = await freePort();
  const env = childEnv({ PATH: `${bin}${path.delimiter}${process.env.PATH}`, WATCHER_PID: at('watcher.pid') });
  const run = start(process.execPath, [CLI_RUN, 'serve', `--port=${port}`], { cwd: dir, env, detached: true, timeout: SPAWN_TIMEOUT * 2 });
  const pids = () => ['server.pid', 'watcher.pid'].map((name) => pidIn(at(name)));
  t.after(async () => {
    await run.end('SIGKILL');
    for (const pid of pids()) if (pid > 0 && alive(pid)) process.kill(pid, 'SIGKILL');
  });
  await t.waitFor(() => assert.ok(pids().every((pid) => pid > 0), run.output()), { timeout: SPAWN_TIMEOUT, interval: 50 });
  return { run, at, pids: pids(), port };
}

/** Hold the verb ended on `code` with nothing of it left: no process, no proxy, no published ports. */
async function assertEndedWhole({ run, at, pids, port }, code) {
  const { status } = await run.done;
  assert.strictEqual(status, code, run.output());
  assert.deepStrictEqual(pids.filter(alive), [], 'the server and the watcher are gone');
  assert.strictEqual(await isPortFree(port), true, 'the public port is free');
  assert.strictEqual(fs.existsSync(at('.temp/ports.json')), false, 'the port map was retracted');
}

describe('omega serve', { skip: process.platform === 'win32' && 'no signal reaches a process on Windows' }, () => {
  test('a server that crashes ends the command with its code, and nothing is left running', { timeout: SPAWN_TIMEOUT * 3 }, async (t) => {
    const served = await serving(t);
    fs.writeFileSync(served.at('crash'), '');

    await assertEndedWhole(served, 7);
  });

  test('a stop ends the command with the signal\'s code, and nothing is left running', { timeout: SPAWN_TIMEOUT * 3 }, async (t) => {
    const served = await serving(t);
    served.run.child.kill('SIGTERM');

    await assertEndedWhole(served, 143);
  });
});
