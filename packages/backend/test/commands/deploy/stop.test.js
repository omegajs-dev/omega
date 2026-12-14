/**
 * Test: `omega deploy --direct` asked to stop while `firebase deploy` sends to
 * the live service, and while it stages, ahead of it. The real verb in a process of its own over a scratch target,
 * with a stand-in `firebase` and `gcloud` on PATH, so nothing leaves this machine.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, start, alive, pidIn, mkTmp, happensWithin, SPAWN_TIMEOUT } = require('@omega.js/backend/test');
const { backendTarget, childEnv } = require('../../lib/_backend-target.js');
const { readDeployRecord } = require('../../../dist/vendor/devkit/deploy-record.js');

const CLI_RUN = require.resolve('../../../dist/cli/run.js');

// The upload: it names its pid, and writes `uploaded` once the service answered, which the file `answer` is.
const FIREBASE = `#!/bin/sh
[ "$1" = "deploy" ] || exit 0
echo $$ > upload.pid
while [ ! -e answer ]; do sleep 0.05; done
: > uploaded
`;

// The step after the upload: it makes the functions public.
const GCLOUD = `#!/bin/sh
: > next-step
echo '[]'
`;

// Loaded ahead of the verb: it asks the verb to stop from inside the stage, which holds the process
// from its first step to its last, so the ask waits unheard until the stage is done.
const STOP_WHILE_STAGING = `const write = process.stdout.write;
process.stdout.write = function (chunk, ...rest) {
  if (String(chunk).includes('Composed dist/.env')) {
    process.stdout.write = write;
    require('node:fs').writeFileSync('asked', '');
    process.kill(process.pid, 'SIGTERM');
  }
  return write.call(this, chunk, ...rest);
};
`;

/**
 * Start the deploy with the stand-ins on its PATH.
 * @param {object} t - The case; its end ends whatever of the run is left
 * @param {string[]} [args] - More of the verb's arguments
 * @param {object} [env] - Vars over the verb's env
 * @returns {{run: object, at: function(string): string}} The verb, and a path in its target
 */
function startDeploy(t, args = [], env = {}) {
  const dir = backendTarget();
  const bin = mkTmp('omega-deploy-stop-bin-');
  for (const [name, body] of [['firebase', FIREBASE], ['gcloud', GCLOUD]]) fs.writeFileSync(path.join(bin, name), body, { mode: 0o755 });

  const at = (name) => path.join(dir, name);
  const run = start(process.execPath, [CLI_RUN, 'deploy', '--direct', ...args], { cwd: dir, env: childEnv({ PATH: `${bin}${path.delimiter}${process.env.PATH}`, ...env }), detached: true, timeout: SPAWN_TIMEOUT * 2 });
  t.after(async () => {
    // The stand-in leaves on its own answer, whatever group it runs in
    fs.writeFileSync(at('answer'), '');
    await run.end('SIGKILL');
  });
  return { run, at };
}

/**
 * Start the deploy and wait until its upload is under way.
 * @param {object} t - The case
 * @returns {Promise<{run: object, at: function(string): string, upload: number}>} startDeploy's answer, and the upload's pid
 */
async function uploading(t) {
  const { run, at } = startDeploy(t);
  await t.waitFor(() => assert.ok(pidIn(at('upload.pid')) > 0, run.output()), { timeout: SPAWN_TIMEOUT, interval: 50 });
  return { run, at, upload: pidIn(at('upload.pid')) };
}

describe('omega deploy --direct asked to stop during its upload', { skip: process.platform === 'win32' && 'no signal reaches a process on Windows' }, () => {
  test('lets the upload finish, starts no step after it, and answers 143', { timeout: SPAWN_TIMEOUT * 3 }, async (t) => {
    const { run, at, upload } = await uploading(t);

    run.child.kill('SIGTERM');
    const ended = await happensWithin(t, () => assert.ok(!alive(upload) || run.child.exitCode !== null || run.child.signalCode !== null), { timeout: 3000, interval: 100 });
    fs.writeFileSync(at('answer'), '');
    const { status } = await run.done;

    assert.strictEqual(ended, false, 'the verb or its upload ended while the service was still answering');
    assert.strictEqual(fs.existsSync(at('uploaded')), true, run.output());
    assert.strictEqual(fs.existsSync(at('next-step')), false, 'the step after the upload started');
    assert.ok(readDeployRecord({ dir: at('.'), target: 'backend' }), `the finished deploy was recorded\n${run.output()}`);
    assert.match(run.output(), /new functions may answer 403.*run the deploy again/i);
    assert.strictEqual(status, 143, run.output());
  });
});

describe('omega deploy --direct asked to stop while it stages', { skip: process.platform === 'win32' && 'no signal reaches a process on Windows' }, () => {
  test('starts no upload, though the stage held the ask to its end, and answers 143', { timeout: SPAWN_TIMEOUT * 3 }, async (t) => {
    const preload = path.join(mkTmp('omega-deploy-stop-preload-'), 'stop-while-staging.js');
    fs.writeFileSync(preload, STOP_WHILE_STAGING);
    const { run, at } = startDeploy(t, ['--only', 'hosting'], { NODE_OPTIONS: `--require ${preload}` });
    fs.writeFileSync(at('answer'), '');
    const { status } = await run.done;

    assert.strictEqual(fs.existsSync(at('asked')), true, `the stage was reached\n${run.output()}`);
    assert.strictEqual(fs.existsSync(at('upload.pid')), false, `firebase deploy was started\n${run.output()}`);
    assert.doesNotMatch(run.output(), /may answer 403/, 'no function was deployed');
    assert.strictEqual(status, 143, run.output());
  });
});
