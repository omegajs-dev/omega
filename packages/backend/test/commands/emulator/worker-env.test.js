/**
 * Test: what a boot hands its functions. A real `omega emulator` over a scratch
 * target whose firebase.json names no Storage, which firebase-tools then never
 * starts: the target's own entry writes down the env each functions worker got.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, start, freePorts, SPAWN_TIMEOUT } = require('@omega.js/backend/test');
const { EMULATORS, backendTarget, childEnv } = require('../../lib/_backend-target.js');

const CLI_RUN = require.resolve('../../../dist/cli/run.js');

// The target's entry: a worker loads it to serve its first call, the function scan before it loads it too.
const ENTRY = `const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
if (process.env.FUNCTIONS_EMULATOR === 'true' && process.env.FUNCTIONS_CONTROL_API !== 'true') {
  const { FIREBASE_STORAGE_EMULATOR_HOST: admin, STORAGE_EMULATOR_HOST: plain } = process.env;
  fs.writeFileSync(path.join(__dirname, '..', 'worker.json'), JSON.stringify({ admin, plain, tmp: os.tmpdir() }));
}
const omega = require('@omega.js/backend');
omega.initialize();
module.exports = omega.functions;
`;

describe('the env of a boot\'s functions', { skip: process.platform === 'win32' && 'no signal reaches a process on Windows' }, () => {
  test('with no Storage in firebase.json a Storage client still stands at a local address, and the stack\'s temp folder is its own and goes with it', { timeout: SPAWN_TIMEOUT * 5 }, async (t) => {
    const ports = await freePorts(EMULATORS);
    const dir = backendTarget({ 'src/index.js': ENTRY }, { ports });
    const firebaseFile = path.join(dir, 'firebase.json');
    const { storage, emulators: { storage: declared, ...emulators }, ...firebase } = JSON.parse(fs.readFileSync(firebaseFile, 'utf8'));
    assert.ok(storage && declared, 'a fresh target declares the Storage this case takes out');
    fs.writeFileSync(firebaseFile, JSON.stringify({ ...firebase, emulators }));

    const run = start(process.execPath, [CLI_RUN, 'emulator', '--no-https'], { cwd: dir, env: childEnv(), detached: true, timeout: SPAWN_TIMEOUT * 4 });
    t.after(() => run.end('SIGKILL'));
    await t.waitFor(() => assert.match(run.output(), /Emulator ready\. Press/), { timeout: SPAWN_TIMEOUT * 3, interval: 200 });
    const worker = JSON.parse(fs.readFileSync(path.join(dir, 'worker.json'), 'utf8'));

    assert.strictEqual(worker.admin, `127.0.0.1:${ports.storage}`);
    assert.strictEqual(worker.plain, `http://127.0.0.1:${ports.storage}`);
    assert.notStrictEqual(fs.realpathSync(worker.tmp), fs.realpathSync(os.tmpdir()), 'the stack has a temp folder of its own');

    run.child.kill('SIGTERM');
    await run.done;
    assert.strictEqual(fs.existsSync(worker.tmp), false, 'the folder went with the stack');
  });
});
