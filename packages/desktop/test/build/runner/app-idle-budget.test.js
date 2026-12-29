// The idle budget every app launch runs under (driveApp): event lines rearm it,
// a whole budget of silence with a case still waiting ends the child and fails the
// launch with a report, the same silence after every case reported only ends it,
// and a crash quotes the child's last stderr lines. Each launch is a real Node
// child standing in for Electron, started without the Chromium switches of the
// launch, which Node would refuse ahead of the app file.

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { stripVTControlCharacters } = require('node:util');
const {
  describe, test, mkTmp, alive, captureWrites, ownEnv, SPAWN_TIMEOUT,
} = require('@omega.js/desktop/test');
const {
  driveApp, idleBudget, lastRuntimeLogLine, EVENT_PREFIX,
} = require('../../../dist/test/runners/app-child.js');

// The two cases a launch runs, and the program text of the line reporting one passed.
const CASES = [{ id: '0', name: 'first' }, { id: '1', name: 'second' }];
const passed = ({ id, name }) => `process.stdout.write('${EVENT_PREFIX}${JSON.stringify({ id, name, status: 'passed', durationMs: 1 })}\\n');`;

// A child that records its pid, shrugs off SIGTERM and never ends on its own.
const STAYS_UP = `
require('node:fs').writeFileSync('pid', String(process.pid));
process.on('SIGTERM', () => {});
setInterval(() => {}, 1000);
`;

/**
 * The program standing in for Electron: Node, run on the last arg alone. Windows runs no
 * shell script, and under the extended env `launch` passes its launch adds only `-r` and
 * the connect trap's preload file, which Node takes too.
 * @param {string} root - The folder the script is written to.
 * @returns {string} Its path.
 */
function standIn(root) {
  if (process.platform === 'win32') return process.execPath;
  const bin = path.join(root, 'electron');
  fs.writeFileSync(bin, `#!/bin/sh\nfor entry; do :; done\nexec "${process.execPath}" "$entry"\n`, { mode: 0o755 });
  return bin;
}

/**
 * Launch the program <source> as an app under driveApp.
 * @param {string} source - The child's program text.
 * @param {object} options - driveApp's own: `cases` (none when left off), `idleMs`, `hint`.
 * @returns {{root: string, lines: string[], drive: Promise<void>}} Its folder, the event lines it handed on, and the drive.
 */
function launch(source, options = {}) {
  const root = mkTmp('desktop-idle-budget-');
  const entry = path.join(root, 'app.js');
  fs.writeFileSync(entry, source);
  const lines = [];
  const drive = driveApp({
    bin: standIn(root), entry, cwd: root, env: { PATH: process.env.PATH, TEST_EXTENDED_MODE: 'true' }, onLine: (line) => lines.push(line), label: 'boot', cases: [], ...options,
  });
  return { root, lines, drive };
}

// The pid a launch's child recorded, once it is gone.
async function endedChild(t, root) {
  const pid = Number(fs.readFileSync(path.join(root, 'pid'), 'utf8'));
  await t.waitFor(() => assert.equal(alive(pid), false, `pid ${pid} is still alive`), { timeout: SPAWN_TIMEOUT });
}

describe('the app launch idle budget', () => {
  test('a launch silent for its budget with a case still waiting is ended past SIGTERM, and fails naming the budget and the hint', async (t) => {
    const { root, drive } = launch(`${passed(CASES[0])}${STAYS_UP}`, {
      cases: CASES, idleMs: 1000, hint: () => 'last runtime.log line: "isLaunchHidden: true"',
    });

    await assert.rejects(drive, { message: 'the boot app printed no case event for 1s; last runtime.log line: "isLaunchHidden: true"' });
    await endedChild(t, root);
  });

  test('the budget firing after EVERY case has reported fails nothing and prints no red line', async (t) => {
    const written = captureWrites(t);
    const { root, lines, drive } = launch(`${CASES.map(passed).join('\n')}${STAYS_UP}`, { cases: CASES, idleMs: 1000 });

    await drive;
    written.stop();
    assert.equal(lines.length, 2, `the event lines handed on: ${lines.join(', ')}`);
    assert.deepEqual(written.stderr.map(stripVTControlCharacters), ['      the boot app went idle after its last report; ending it\n']);
    await endedChild(t, root);
  });

  test('each event line rearms the budget, so a launch reporting past one budget runs to its end', async () => {
    const { lines, drive } = launch(`
let sent = 0;
const timer = setInterval(() => {
  sent += 1;
  process.stdout.write('${EVENT_PREFIX}' + sent + '\\n');
  if (sent === 30) clearInterval(timer);
}, 120);
`, { idleMs: 3000 });

    await drive;
    assert.deepEqual(lines, Array.from({ length: 30 }, (_, index) => `${EVENT_PREFIX}${index + 1}`));
  });

  test('a launch slower than its case\'s own limit leaves that case the whole of it', async () => {
    // The app starts inside the launch's 4s and its case ends inside its own 3s, both silent: 5.2s in all.
    const cases = [{ ...CASES[0], timeout: 3000 }];
    const idleMs = idleBudget(cases, { env: ownEnv({ OMEGA_TEST_BOOT_TIMEOUT_MS: '4000' }) });
    const { lines, drive } = launch(`
const started = () => setTimeout(() => { ${passed(CASES[0])} }, 2000);
setTimeout(started, 3200);
`, { cases, idleMs });

    await drive;
    assert.equal(lines.length, 1, `the event lines handed on: ${lines.join(', ')}`);
  });

  test('a case that states no limit counts for the 30s the app gives it, and a launch with no case for none', () => {
    const env = ownEnv(['OMEGA_TEST_BOOT_TIMEOUT_MS']);
    const budgets = [
      [], [{ id: '0' }], [{ id: '0', timeout: 30000 }], [{ id: '0', timeout: 1000 }],
    ].map((cases) => idleBudget(cases, { env }));

    assert.deepEqual(budgets, [60000, 90000, 90000, 61000]);
  });

  test('a launch that exits non-zero fails quoting its last stderr lines', async () => {
    const { drive } = launch(`
process.stderr.write('first stderr line\\nlast stderr line\\n');
process.exitCode = 3;
`);

    await assert.rejects(drive, { message: 'the boot app exited with code 3:\nfirst stderr line\nlast stderr line' });
  });
});

describe('the last runtime.log line a stuck boot reports', () => {
  test('is the log\'s last non-empty line', () => {
    const root = mkTmp('desktop-runtime-log-');
    fs.mkdirSync(path.join(root, 'logs'));
    fs.writeFileSync(path.join(root, 'logs', 'runtime.log'), 'first line\n[@omega.js/desktop:startup] isLaunchHidden: true\n\n');

    assert.equal(lastRuntimeLogLine(root), '[@omega.js/desktop:startup] isLaunchHidden: true');
  });

  test('names a boot that died before the logger opened a file', () => {
    assert.equal(lastRuntimeLogLine(mkTmp('desktop-runtime-log-')), '(no runtime.log)');
  });

  test('names an empty log', () => {
    const root = mkTmp('desktop-runtime-log-');
    fs.mkdirSync(path.join(root, 'logs'));
    fs.writeFileSync(path.join(root, 'logs', 'runtime.log'), '\n');

    assert.equal(lastRuntimeLogLine(root), '(runtime.log is empty)');
  });
});
