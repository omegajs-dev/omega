// endRun, how every harness app ends its run: a real Electron main calls it, and the
// case reads the child's exit code, its last stdout line, what its `exit` listener
// wrote, and how long the end took after the main asked for it.

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, mkTmp } = require('@omega.js/desktop/test');
const {
  NO_ELECTRON_REASON, resolveElectron, appEnv, spawnApp, childEnded,
} = require('../../../dist/test/runners/app-child.js');

const END_RUN = path.join(__dirname, '..', '..', '..', 'dist', 'utils', 'end-run.js');
const BIN = resolveElectron(path.join(__dirname, '..', '..', '..'));

// Electron's app.exit(), the end endRun replaced, could wait seconds on the profile's shutdown work;
// the bound leaves room for a busy machine, and the flush check is what tells the two ends apart.
const QUICK_MS = 3000;

// More than a pipe holds, so the end must wait for it to drain.
const PAYLOAD_BYTES = 4 * 1024 * 1024;

// An Electron main on its own profile, no dock icon, that asks for the end once ready.
const MAIN = `
const fs = require('node:fs');
const path = require('node:path');
const { app } = require('electron');
const { endRun } = require(${JSON.stringify(END_RUN)});
app.setPath('userData', path.join(__dirname, 'profile'));
if (app.dock) app.dock.hide();
process.on('exit', (code) => fs.writeFileSync(path.join(__dirname, 'exit-listener'), String(code)));
app.whenReady().then(() => {
  process.stdout.write('ending\\n');
  process.stdout.write(\`\${'x'.repeat(${PAYLOAD_BYTES})}\\nlast line\\n\`);
  endRun(3);
});
`;

describe('endRun', { skip: BIN ? false : NO_ELECTRON_REASON }, () => {
  test('an Electron main calling endRun(3) exits with code 3 at once, every line it wrote out and its exit listener run', async () => {
    const root = mkTmp('desktop-end-run-');
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'end-run-probe', main: 'main.js' }));
    fs.writeFileSync(path.join(root, 'main.js'), MAIN);

    const child = spawnApp({ bin: BIN, entry: root, cwd: root, env: appEnv() });
    let stdout = '';
    let askedAt = null;
    let exitedAt = null;
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
      if (askedAt === null && stdout.includes('ending\n')) askedAt = Date.now();
    });
    child.once('exit', () => { exitedAt = Date.now(); });
    const end = await childEnded(child);

    assert.deepEqual(end, { code: 3, signal: null }, 'how the app ended');
    assert.equal(fs.readFileSync(path.join(root, 'exit-listener'), 'utf8'), '3', 'the code the exit listener was handed');
    assert.ok(stdout.endsWith('\nlast line\n'), `the last line the main wrote before the end, out of ${stdout.length} bytes`);
    assert.notEqual(askedAt, null, 'the main printed its line before the end');
    assert.ok(exitedAt - askedAt < QUICK_MS, `the end took ${exitedAt - askedAt}ms after the main asked for it`);
  });
});
