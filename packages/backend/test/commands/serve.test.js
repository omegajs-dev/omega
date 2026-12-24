/**
 * Test: `omega serve` ends whole, whatever ends it. The real verb in a process
 * of its own over a scratch target, with a stand-in `firebase` and `nodemon` on
 * PATH. The HTTPS proxy is the real one, so the file needs mkcert.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, needs, start, alive, pidIn, mkTmp, freePort, SPAWN_TIMEOUT } = require('@omega.js/backend/test');
const { isPortFree } = require('@omega.js/backend/config');
const { commandOnPath } = require('../../dist/vendor/devkit/command-path.js');
const { backendTarget, holdPort, emulatorsOn, childEnv } = require('../lib/_backend-target.js');

const CLI_RUN = require.resolve('../../dist/cli/run.js');

// The one port firebase-tools never serves hosting on. The cases that name it hold no port at all.
const NEVER_HOSTING = 5001;

// The server: it names its pid, says what `says` has it say, and stays up until the file `crash` is there.
const FIREBASE = (says = '') => `#!/bin/sh
[ "$1" = "serve" ] || exit 0
echo $$ > server.pid
${says}
while [ ! -e crash ]; do sleep 0.05; done
exit 7
`;

// Hosting on the port after the one it was given, as firebase-tools says it, once the watcher is up to be ended too.
const TAKES_THE_NEXT_PORT = `while [ ! -s watcher.pid ]; do sleep 0.05; done
echo "$3" > given
echo "✔  hosting[demo-runner]: Local server: http://localhost:$(($3 + 1))"`;

// The watcher: it names its pid in the target, since it runs in the package's own folder.
const NODEMON = `#!/bin/sh
echo $$ > "$TARGET_DIR/watcher.pid"
exec sleep 1000
`;

// The real mkcert, which waits for the file `port-taken` ahead of the certificates: the last step before the HTTPS server.
const WAITING_MKCERT = () => `#!/bin/sh
case "$1" in
  -*) ;;
  *) : > "$TARGET_DIR/certs-asked"; while [ ! -e "$TARGET_DIR/port-taken" ]; do sleep 0.05; done ;;
esac
exec "${commandOnPath('mkcert')}" "$@"
`;

/**
 * Start the verb over a fresh target.
 * @param {object} t - The case; its end ends whatever of the run is left
 * @param {{port?: number|null, flags?: string[], stands?: Object<string, string>, files?: object}} [options] - The `--port`, a free one by default and none for null, more flags, stand-ins by name over the server and the watcher, and more files of the target
 * @returns {Promise<{run: object, at: function(string): string, pids: function(): number[], port: number|null}>} The verb, a path in its target, the pids written so far and the `--port`
 */
async function startServe(t, { port, flags = [], stands = {}, files = {} } = {}) {
  const dir = backendTarget(files);
  const bin = mkTmp('omega-serve-bin-');
  for (const [name, body] of Object.entries({ firebase: FIREBASE(), nodemon: NODEMON, ...stands })) fs.writeFileSync(path.join(bin, name), body, { mode: 0o755 });

  const at = (name) => path.join(dir, name);
  const publicPort = port === undefined ? await freePort() : port;
  const pin = publicPort === null ? [] : [`--port=${publicPort}`];
  const env = childEnv({ PATH: `${bin}${path.delimiter}${process.env.PATH}`, TARGET_DIR: dir });
  const run = start(process.execPath, [CLI_RUN, 'serve', ...pin, ...flags], { cwd: dir, env, detached: true, timeout: SPAWN_TIMEOUT * 2 });
  const pids = () => ['server.pid', 'watcher.pid'].map((name) => pidIn(at(name))).filter((pid) => pid > 0);
  t.after(async () => {
    await run.end('SIGKILL');
    for (const pid of pids()) if (alive(pid)) process.kill(pid, 'SIGKILL');
  });
  return { run, at, pids, port: publicPort };
}

/** startServe, once its server and its watcher are up. */
async function serving(t, options) {
  const served = await startServe(t, options);
  await t.waitFor(() => assert.strictEqual(served.pids().length, 2, served.run.output()), { timeout: SPAWN_TIMEOUT, interval: 50 });
  return served;
}

const PORTS_FILE = path.join('.temp', 'ports.json');

/** Hold the verb ended on `code` with nothing of it left: no process, no proxy, no published ports but <othersPorts>, a map another run published. */
async function assertEndedWhole({ run, at, pids, port }, code, { othersPorts = null } = {}) {
  const { status } = await run.done;
  assert.strictEqual(status, code, run.output());
  assert.deepStrictEqual(pids().filter(alive), [], 'the server and the watcher are gone');
  assert.strictEqual(await isPortFree(port), true, 'the public port is free');
  const published = fs.existsSync(at(PORTS_FILE)) ? fs.readFileSync(at(PORTS_FILE), 'utf8') : null;
  assert.strictEqual(published, othersPorts, 'its own port map was retracted, and another run\'s left alone');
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

  test('a hosting port lost to another program ends the command with 1 and names it, and nothing is left running', { timeout: SPAWN_TIMEOUT * 3 }, async (t) => {
    const served = await serving(t, { stands: { firebase: FIREBASE(TAKES_THE_NEXT_PORT) } });

    await assertEndedWhole(served, 1);
    const given = fs.readFileSync(served.at('given'), 'utf8').trim();
    assert.match(served.run.output(), new RegExp(`Port ${given} \\(hosting\\) was taken while the server started`));
  });

  test('a public HTTPS port lost while it stages ends the command with 1 and names it, and only another run\'s port map is left', { timeout: SPAWN_TIMEOUT * 3, skip: needs('mkcert') }, async (t) => {
    const served = await startServe(t, { stands: { mkcert: WAITING_MKCERT() } });
    await t.waitFor(() => assert.ok(fs.existsSync(served.at('certs-asked')), served.run.output()), { timeout: SPAWN_TIMEOUT, interval: 20 });
    const release = await holdPort(served.port);
    t.after(release);
    // An emulator of the same target, published before this command could
    const othersPorts = JSON.stringify({ ports: { hosting: served.port }, pid: process.pid });
    fs.mkdirSync(served.at('.temp'), { recursive: true });
    fs.writeFileSync(served.at(PORTS_FILE), othersPorts);
    fs.writeFileSync(served.at('port-taken'), '');

    await served.run.done;
    // The stranger's hold ends first, so what the check then finds on the port is the command's
    await release();
    await assertEndedWhole(served, 1, { othersPorts });
    assert.match(served.run.output(), new RegExp(`Port ${served.port} \\(https\\) was taken while the server started`));
  });

  test('a --port firebase never serves hosting on is refused, and nothing is staged or started', { timeout: SPAWN_TIMEOUT * 3 }, async (t) => {
    const { run, at, pids } = await startServe(t, { port: NEVER_HOSTING, flags: ['--no-https'] });
    const { status } = await run.done;

    assert.strictEqual(status, 1, run.output());
    assert.ok(run.output().includes(`Port ${NEVER_HOSTING} (pinned via --port) is one firebase never serves hosting on: pick another`), run.output());
    assert.strictEqual(fs.existsSync(at('dist/index.js')), false, 'the target was not staged');
    assert.deepStrictEqual(pids(), [], 'no server and no watcher was started');
  });

  test('a --port another program holds is refused in the flag\'s own name, and nothing is staged or started', { timeout: SPAWN_TIMEOUT * 3 }, async (t) => {
    const port = await freePort();
    t.after(await holdPort(port));
    const { run, at, pids } = await startServe(t, { port, flags: ['--no-https'] });
    const { status } = await run.done;

    assert.strictEqual(status, 1, run.output());
    assert.match(run.output(), new RegExp(`Port ${port} \\(pinned via --port\\)`), 'the flag is what it names');
    assert.ok(!run.output().includes('config ports'), `never a setting the brand may not have: ${run.output()}`);
    assert.strictEqual(fs.existsSync(at('dist/index.js')), false, 'the target was not staged');
    assert.deepStrictEqual(pids(), [], 'no server and no watcher was started');
  });

  test('a target whose hosting port is one firebase never serves hosting on is served on a later one', { timeout: SPAWN_TIMEOUT * 3 }, async (t) => {
    const { run, at } = await serving(t, {
      port: null,
      flags: ['--no-https'],
      stands: { firebase: FIREBASE('echo "$3" > given') },
      files: { 'firebase.json': JSON.stringify({ firestore: { rules: 'dist/firestore.rules' }, emulators: emulatorsOn({ hosting: NEVER_HOSTING }) }) },
    });
    // pidIn reads any whole number a script wrote, 0 until it is there
    await t.waitFor(() => assert.ok(pidIn(at('given')) > 0, run.output()), { timeout: SPAWN_TIMEOUT, interval: 50 });

    const given = pidIn(at('given'));
    assert.ok(given > NEVER_HOSTING, `firebase was handed ${given}\n${run.output()}`);
  });
});
