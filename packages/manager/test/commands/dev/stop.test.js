/**
 * `omega dev` asked to stop, as a REAL process over one real leg: a custom
 * target's `start` script standing in for the backend's. It starts an "emulator"
 * in a process group of its own, as firebase's is, and ends it in a teardown
 * that takes a moment. Only the manage cycle and the freshness sweep stand down.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, start, alive, pidIn, writeTree, verbEnv, askUntilEnded, SPAWN_TIMEOUT } = require('@omega.js/devkit/test');

// The started verb inherits it: no real `claude` or `gh`, and no real ~/.omega
require('../../lib/machine-floor.js');

const MANAGER = path.resolve(__dirname, '..', '..', '..');

// The dev command on the brand it starts in, with nothing of the machine's read or built.
const DRIVER = `
const { stubModule } = require('@omega.js/devkit/test');
stubModule(require.resolve(${JSON.stringify(path.join(MANAGER, 'src', 'manage.js'))}), { runManage: async () => ({ hasErrors: false, results: {}, brand: {} }) });
stubModule(require.resolve('@omega.js/devkit/local'), {
  ...require('@omega.js/devkit/local'),
  freshnessSweep: () => ({ checked: [], healed: [], staleLinked: [], healFailed: [], failed: [] }),
  resolveLinkedMonorepo: () => null,
});
require(${JSON.stringify(path.join(MANAGER, 'src', 'commands', 'dev.js'))})({}).catch((error) => { console.error(error); process.exit(1); });
`;

/**
 * The stand-in leg: it names itself and its emulator, and on its first stop signal
 * ends the emulator after `teardownMs`, then says the teardown ran.
 * @param {number} teardownMs - How long its teardown takes
 * @returns {string} The script
 */
const leg = (teardownMs) => `const fs = require('node:fs');
const { spawn } = require('node:child_process');
const emulator = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' });
let stopping = false;
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => {
  if (stopping) return;
  stopping = true;
  fs.writeFileSync('stopping', '');
  setTimeout(() => {
    process.kill(emulator.pid, 'SIGKILL');
    fs.writeFileSync('swept', '');
    process.exit(0);
  }, ${teardownMs});
});
fs.writeFileSync('emulator.pid', String(emulator.pid));
fs.writeFileSync('leg.pid', String(process.pid));
`;

/**
 * Start `omega dev` on a fresh brand and wait for its leg to be up.
 * @param {object} t - The case; its end ends whatever of the run is left
 * @param {number} teardownMs - How long the leg's teardown takes
 * @returns {Promise<{dev: object, pids: number[], wrote: function(string): boolean}>} The run, its leg's and emulator's pids, and whether the leg wrote a file
 */
async function startDev(t, teardownMs) {
  const root = writeTree({
    'config/omega.json5': "{ brand: { id: 'stop-brand', name: 'Stop Brand', url: 'https://stop-brand.test' }, targets: { stack: { type: 'custom' } } }",
    'targets/stack/package.json': JSON.stringify({ name: 'stop-stack', private: true, scripts: { start: 'node leg.js' } }),
    'targets/stack/leg.js': leg(teardownMs),
  }, 'omega-dev-stop-');
  const at = (name) => path.join(root, 'targets', 'stack', name);
  const pids = () => [pidIn(at('leg.pid')), pidIn(at('emulator.pid'))];

  const dev = start(process.execPath, ['-e', DRIVER], { cwd: root, env: verbEnv({ NODE_PATH: path.join(MANAGER, '..', '..', 'node_modules') }), detached: true, timeout: SPAWN_TIMEOUT * 2 });
  t.after(() => pids().filter((pid) => pid > 0 && alive(pid)).forEach((pid) => process.kill(pid, 'SIGKILL')));
  await t.waitFor(() => assert.ok(pids().every((pid) => pid > 0), dev.output()), { timeout: SPAWN_TIMEOUT, interval: 50 });
  return { dev, pids: pids(), wrote: (name) => fs.existsSync(at(name)) };
}

describe('omega dev asked to stop', { skip: process.platform === 'win32' && 'no process groups on Windows' }, () => {
  test('one Ctrl+C, which npm hands on twice, is one ask: the leg\'s teardown runs to its end and nothing is left', { timeout: SPAWN_TIMEOUT * 3 }, async (t) => {
    const { dev, pids, wrote } = await startDev(t, 1000);

    dev.child.kill('SIGINT');
    dev.child.kill('SIGINT');
    const { status } = await dev.done;

    assert.strictEqual(wrote('swept'), true, dev.output());
    assert.strictEqual(status, 130, dev.output());
    await t.waitFor(() => assert.deepStrictEqual(pids.filter(alive), []), { timeout: SPAWN_TIMEOUT });
  });

  test('exactly one more ask ends every leg at once, the emulator in a process group of its own too', { timeout: SPAWN_TIMEOUT * 3 }, async (t) => {
    const { dev, pids, wrote } = await startDev(t, SPAWN_TIMEOUT * 4);

    dev.child.kill('SIGINT');
    const { status } = await askUntilEnded(t, dev, () => assert.ok(wrote('stopping'), dev.output()), 'SIGTERM');

    assert.strictEqual(wrote('swept'), false, 'the teardown never finished');
    // 143 is the second ask's: the first one's own ending answers 130
    assert.strictEqual(status, 143, dev.output());
    await t.waitFor(() => assert.deepStrictEqual(pids.filter(alive), []), { timeout: SPAWN_TIMEOUT });
  });
});
