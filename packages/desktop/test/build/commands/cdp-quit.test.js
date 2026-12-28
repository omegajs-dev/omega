// What `omega cdp quit` waits on, against real processes: a stand-in app
// answering a DevTools port, started by a wrapper named `omega dev` as a
// target's `npm start` does, and a stand-in `osascript` that asks it to end.

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, start, alive, endTree, pidIn, freePort, writeTree, verbEnv, SPAWN_TIMEOUT } = require('@omega.js/desktop/test');

const QUIT = path.join(__dirname, '..', '..', '..', 'dist', 'commands', 'cdp', 'quit.js');

const APP = `
require('node:http').createServer((request, response) => response.end('{}')).listen(Number(process.env.OMEGA_CDP_PORT), '127.0.0.1', () => {
  require('node:fs').writeFileSync('app.pid', String(process.pid));
});
`;

// The command that starts the app: it outlives the app by STAYS ms, or for good with none.
const WRAPPER = `
require('node:fs').writeFileSync('wrapper.pid', String(process.pid));
const stays = Number(process.env.STAYS);
setInterval(() => {}, 60000);
require('node:child_process').spawn(process.execPath, ['app.js'], { stdio: 'ignore' })
  .on('exit', () => { if (stays) setTimeout(() => process.exit(0), stays); });
`;

// One line of JSON, read once the app answers its port.
const reading = (expression) => `
(async () => {
  const fs = require('node:fs');
  const quit = require(${JSON.stringify(QUIT)});
  while (!fs.existsSync('app.pid')) await new Promise((resolve) => setTimeout(resolve, 50));
  const alive = (file) => { try { return process.kill(Number(fs.readFileSync(file, 'utf8')), 0); } catch { return false; } };
  console.log(JSON.stringify(${expression}));
})().catch((error) => { console.error(error); process.exit(1); });
`;

/** A target's folder with the stand-ins in it, and the one end of whatever a case leaves running there. */
async function makeTarget(t, { stays = 0 } = {}) {
  const dir = writeTree({
    'app.js': APP,
    'omega dev': WRAPPER,
    'bin/osascript': '#!/bin/sh\n: > asked\nkill "$(cat app.pid)"\n',
  }, 'omega-cdp-quit-');
  fs.chmodSync(path.join(dir, 'bin', 'osascript'), 0o755);
  const pid = (name) => pidIn(path.join(dir, `${name}.pid`));
  t.after(() => {
    for (const each of [pid('wrapper'), pid('app')]) if (each > 0 && alive(each)) endTree(each, 'SIGKILL');
  });
  const env = verbEnv({
    PATH: `${path.join(dir, 'bin')}${path.delimiter}${process.env.PATH}`,
    OMEGA_CDP_PORT: String(await freePort()),
    STAYS: String(stays),
  });
  return { pid, options: { cwd: dir, env } };
}

/** The line a reading printed, parsed, its process ended well. */
async function answerOf(reader) {
  const { status } = await reader.done;
  assert.strictEqual(status, 0, reader.output());
  return JSON.parse(reader.stdout());
}

describe('omega cdp quit', { skip: process.platform !== 'darwin' && 'quit is macOS-only', timeout: SPAWN_TIMEOUT * 2 }, () => {
  test('returns once the app and the `omega dev` that started it have both ended', async (t) => {
    const { options } = await makeTarget(t, { stays: 1000 });
    start(process.execPath, ['omega dev'], { ...options, detached: true });

    const answer = await answerOf(start(process.execPath, ['-e', reading(`[await quit.quitAndDrain(['Electron']), alive('app.pid'), alive('wrapper.pid')]`)], options));

    assert.deepStrictEqual(answer, [true, false, false]);
  });

  // Behind a flag can stand a value the app keeps out of its logs
  test('a process that never ends is named in the warning, up to its first flag', async (t) => {
    const { pid, options } = await makeTarget(t);
    start(process.execPath, ['omega dev', '--pair=CODE'], { ...options, detached: true });

    const reader = start(process.execPath, ['-e', reading(`await quit.quitAndDrain(['Electron'], { limit: 500 })`)], options);

    assert.strictEqual(await answerOf(reader), true);
    assert.match(reader.stderr(), new RegExp(`still running[^]*\\b${pid('wrapper')} .*omega dev$`, 'm'));
    assert.doesNotMatch(reader.stderr(), /app\.js/);
  });

  test('an ended app its blocked starter has not collected yet is gone, so quit returns with no warning', async (t) => {
    const { options } = await makeTarget(t);
    // One script that starts the app, then blocks on quit: the ended app stays its zombie until quit returns.
    const starter = `
      const { spawn, spawnSync } = require('node:child_process');
      spawn(process.execPath, ['app.js'], { stdio: 'ignore' });
      process.exit(spawnSync(process.execPath, ['-e', process.env.QUITTING], { stdio: 'inherit' }).status);
    `;
    const QUITTING = reading(`[await quit.quitAndDrain(['Electron'], { limit: 500 }), alive('app.pid')]`);

    const reader = start(process.execPath, ['-e', starter], { ...options, env: { ...options.env, QUITTING } });

    assert.deepStrictEqual(await answerOf(reader), [true, true], 'the ended app still holds its pid');
    assert.strictEqual(reader.stderr(), '');
  });

  test('a pid that now shows another start time is another program\'s, and is not waited on', async (t) => {
    const { pid, options } = await makeTarget(t);
    // A `ps` that dates every process anew once the app was asked to quit, as if each pid had been handed on.
    const bin = writeTree({ ps: '#!/bin/sh\nPATH="${PATH#*:}"\n[ -e asked ] || exec ps "$@"\nout=$(ps "$@"); code=$?\nprintf %s "$out" | sed "s/\\(:[0-9][0-9]\\) 20[0-9][0-9]/\\1 1970/"\nexit $code\n' }, 'omega-cdp-ps-');
    fs.chmodSync(path.join(bin, 'ps'), 0o755);
    start(process.execPath, ['omega dev'], { ...options, detached: true });

    const reader = start(process.execPath, ['-e', reading(`[await quit.quitAndDrain(['Electron'], { limit: 500 }), alive('wrapper.pid')]`)], {
      ...options, env: { ...options.env, PATH: `${bin}${path.delimiter}${options.env.PATH}` },
    });

    assert.deepStrictEqual(await answerOf(reader), [true, true]);
    assert.strictEqual(reader.stderr(), '');
    assert.strictEqual(alive(pid('wrapper')), true);
  });
});

describe('the processes a quit waits on', { skip: process.platform === 'win32' && 'no ps on Windows', timeout: SPAWN_TIMEOUT * 2 }, () => {
  const LISTED = reading('quit.appProcesses(Number(process.env.OMEGA_CDP_PORT)).map((each) => each.pid)');
  const sorted = (pids) => [...pids].sort((one, other) => one - other);

  test('never hold the shell that runs quit, though it started the app too', async (t) => {
    const { pid, options } = await makeTarget(t);
    const shell = start('/bin/bash', ['-c', `"${process.execPath}" 'omega dev' >/dev/null 2>&1 & "${process.execPath}" -e "$LISTED"; exit $?`], {
      ...options, env: { ...options.env, LISTED }, detached: true,
    });

    assert.deepStrictEqual(await answerOf(shell), sorted([pid('wrapper'), pid('app')]));
  });

  test('never hold the terminal\'s shell the app was started from, when quit runs in another', async (t) => {
    const { pid, options } = await makeTarget(t);
    // Job control, as in a terminal: the wrapper leads a group of its own below the shell.
    const shell = start('/bin/bash', ['-c', `set -m; "${process.execPath}" 'omega dev' & wait`], { ...options, detached: true });

    const listed = await answerOf(start(process.execPath, ['-e', LISTED], options));

    assert.deepStrictEqual(listed, sorted([pid('wrapper'), pid('app')]));
    assert.strictEqual(alive(shell.child.pid), true, 'the shell stood while the list was read');
  });
});
