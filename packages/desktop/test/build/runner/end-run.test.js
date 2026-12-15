// endRun, how every harness app ends its run: a real Electron main calls it, and the
// case reads the child's exit code, its last stdout line, what its `exit` listener
// wrote, that Electron's own shutdown never ran, and that no lock folder is left.

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, mkTmp, SPAWN_TIMEOUT } = require('@omega.js/desktop/test');
const {
  NO_ELECTRON_REASON, resolveElectron, appEnv, spawnApp, childEnded,
} = require('../../../dist/test/runners/app-child.js');

const END_RUN = path.join(__dirname, '..', '..', '..', 'dist', 'utils', 'end-run.js');
const BIN = resolveElectron(path.join(__dirname, '..', '..', '..'));

// More than a pipe holds, so the end must wait for it to drain.
const PAYLOAD_BYTES = 4 * 1024 * 1024;

// An Electron main on its own profile, no dock icon, that asks for the end once ready. Electron's
// app.exit() says `quit`, then can wait seconds on the profile's shutdown work; endRun never reaches it.
const MAIN = `
const fs = require('node:fs');
const path = require('node:path');
const { app } = require('electron');
const { endRun } = require(${JSON.stringify(END_RUN)});
app.setPath('userData', path.join(__dirname, 'profile'));
if (app.dock) app.dock.hide();
process.on('exit', (code) => fs.writeFileSync(path.join(__dirname, 'exit-listener'), String(code)));
app.on('quit', () => fs.writeFileSync(path.join(__dirname, 'electron-shutdown'), ''));
app.whenReady().then(() => {
  process.stdout.write(\`\${'x'.repeat(${PAYLOAD_BYTES})}\\nlast line\\n\`);
  endRun(3);
});
`;

// An Electron main that holds the single-instance lock, notes the temp folder its profile's
// `SingletonSocket` points into, then asks for the end.
const LOCKED_MAIN = `
const fs = require('node:fs');
const path = require('node:path');
const { app } = require('electron');
const { endRun } = require(${JSON.stringify(END_RUN)});
app.setPath('userData', path.join(__dirname, 'profile'));
if (app.dock) app.dock.hide();
if (!app.requestSingleInstanceLock()) throw new Error('the probe did not get the single-instance lock');
app.whenReady().then(() => {
  const folder = path.dirname(fs.readlinkSync(path.join(app.getPath('userData'), 'SingletonSocket')));
  fs.writeFileSync(path.join(__dirname, 'lock-folder'), JSON.stringify({ folder, existed: fs.existsSync(folder) }));
  endRun(3);
});
`;

const NO_LOCK_FOLDER = process.platform === 'win32' && 'Electron on Windows keeps no lock folder in the temp folder';

/**
 * A probe app in a temp folder of its own, its main `main`.
 * @returns {string} The app's folder
 */
function probeApp(main) {
  const root = mkTmp('desktop-end-run-');
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'end-run-probe', main: 'main.js' }));
  fs.writeFileSync(path.join(root, 'main.js'), main);
  return root;
}

describe('endRun', { skip: BIN ? false : NO_ELECTRON_REASON }, () => {
  test('an Electron main holding the single-instance lock exits with 3 from endRun(3), its lock folder gone', { skip: NO_LOCK_FOLDER }, async (t) => {
    const root = probeApp(LOCKED_MAIN);

    const end = await childEnded(spawnApp({ bin: BIN, entry: root, cwd: root, env: appEnv() }));

    assert.deepEqual(end, { code: 3, signal: null }, 'how the app ended');
    const { folder, existed } = JSON.parse(fs.readFileSync(path.join(root, 'lock-folder'), 'utf8'));
    assert.equal(existed, true, `the running app's lock folder ${folder} was there`);
    await t.waitFor(() => assert.equal(fs.existsSync(folder), false, `${folder} is still there`), { timeout: SPAWN_TIMEOUT });
  });

  test('an Electron main calling endRun(3) exits with code 3 at once, every line it wrote out and its exit listener run', async () => {
    const root = probeApp(MAIN);

    const child = spawnApp({ bin: BIN, entry: root, cwd: root, env: appEnv() });
    let stdout = '';
    child.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
    const end = await childEnded(child);

    assert.deepEqual(end, { code: 3, signal: null }, 'how the app ended');
    assert.equal(fs.readFileSync(path.join(root, 'exit-listener'), 'utf8'), '3', 'the code the exit listener was handed');
    assert.ok(stdout.endsWith('\nlast line\n'), `the last line the main wrote before the end, out of ${stdout.length} bytes`);
    assert.equal(fs.existsSync(path.join(root, 'electron-shutdown')), false, 'the process ended without Electron\'s own shutdown');
  });
});
