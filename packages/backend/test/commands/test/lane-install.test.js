/**
 * `omega test --lane=<name>` in a consumer's backend target finds and runs the
 * lane's suites: the framework there is a real copy under the target's
 * `node_modules`, which the target's git ignores, as an install leaves it. The
 * run is the copy's own CLI in a scratch custom-server target, so nothing boots.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, run, writeTree, alive, pidIn, trackedFiles, SPAWN_TIMEOUT, VERB_TIMEOUT, VERB_CASE_TIMEOUT, LANE_ENV } = require('@omega.js/backend/test');
const { resolvePackageDir } = require('../../../dist/vendor/devkit/local.js');
const { backendTarget, runVerb, MARK_SUITE } = require('../../lib/_backend-target.js');

// The backend package, and the parts of it an install carries but `test/`.
const BACKEND = path.resolve(__dirname, '..', '..', '..');
const INSTALLED_PARTS = ['package.json', 'bin', 'dist', 'templates'];

// A lane suite that leaves the lane var it saw in `lane-ran.txt` at the target root, five folders up from its own.
const LANE_MARK_SUITE = `const fs = require('node:fs');
const path = require('node:path');
const { test } = require('@omega.js/backend/test');

test('the lane suite ran', () => {
  fs.writeFileSync(path.resolve(__dirname, '..', '..', '..', '..', '..', 'lane-ran.txt'), String(process.env.${LANE_ENV}));
});
`;

// A stand-in Stripe CLI: it records its pid beside itself, says the tunnel is up, and holds until stopped.
const STRIPE_STAND_IN = `#!/bin/sh
echo $$ > "$(dirname "$0")/listen.pid"
echo 'Ready! stand-in forwarder'
exec sleep 600
`;

/**
 * A custom-server target in its own git work tree that ignores `node_modules`,
 * holding a copy of this package where the linked one was, each dependency it
 * declares beside it, its lane folder the mark suite alone, the lane's test key,
 * and a catalogue of the free plan alone, so the lane's fixture step asks Stripe
 * for nothing.
 * @param {object} [files] - More `{ relativePath: content }` files of the target
 * @returns {{dir: string, installed: string}} The target, and the installed package's root
 */
function consumerTarget(files = {}) {
  const dir = backendTarget({ '.gitignore': 'node_modules\n', '.env.testing': 'STRIPE_SECRET_KEY="sk_test_runner"\n', ...files }, { custom: true });
  const configFile = path.join(dir, 'config', 'omega.json5');
  const config = JSON.parse(fs.readFileSync(configFile, 'utf8'));
  config.payment.products = config.payment.products.filter((product) => product.id === 'basic');
  fs.writeFileSync(configFile, JSON.stringify(config, null, 2));
  const installed = path.join(dir, 'node_modules', '@omega.js', 'backend');
  fs.rmSync(installed);
  for (const part of INSTALLED_PARTS) fs.cpSync(path.join(BACKEND, part), path.join(installed, part), { recursive: true });
  for (const name of Object.keys(require(path.join(BACKEND, 'package.json')).dependencies)) {
    const link = path.join(dir, 'node_modules', name);
    fs.mkdirSync(path.dirname(link), { recursive: true });
    fs.symlinkSync(resolvePackageDir(name, BACKEND), link, 'dir');
  }
  fs.mkdirSync(path.join(installed, 'test', 'stripe-live'), { recursive: true });
  fs.writeFileSync(path.join(installed, 'test', 'stripe-live', 'mark.test.js'), LANE_MARK_SUITE);
  const init = run('git', ['init', '-q'], { cwd: dir });
  assert.strictEqual(init.status, 0, init.output);
  return { dir, installed };
}

/**
 * Each file of the target its git sees but the verb's own log, with its contents.
 * @param {string} dir - The target
 * @returns {Object<string, string>} Relative path to contents
 */
function targetFiles(dir) {
  const files = trackedFiles(dir, ['.']).filter((file) => !file.startsWith('logs/'));
  return Object.fromEntries(files.map((file) => [file, fs.readFileSync(path.join(dir, file), 'utf8')]));
}

/**
 * The verb env with the stand-in Stripe CLI first on the PATH.
 * @returns {{env: object, pidFile: string}} The env, and where the stand-in writes its pid
 */
function laneEnv() {
  const bin = writeTree({ stripe: STRIPE_STAND_IN }, 'omega-lane-bin-');
  fs.chmodSync(path.join(bin, 'stripe'), 0o755);
  return { env: { PATH: `${bin}${path.delimiter}${process.env.PATH}` }, pidFile: path.join(bin, 'listen.pid') };
}

describe('omega test --lane on a consumer backend target', { skip: process.platform === 'win32' && 'the stand-in stripe is a shell script' }, () => {
  test('the lane comes up on a custom-server backend: its suites run with the lane var, and its forwarder stops with the run', { timeout: VERB_CASE_TIMEOUT }, async (t) => {
    const { dir, installed } = consumerTarget();
    const { env, pidFile } = laneEnv();
    // A run that never stopped its forwarder leaves this case's own stand-in holding
    t.after(() => {
      const forwarder = pidIn(pidFile);
      if (alive(forwarder)) process.kill(forwarder, 'SIGKILL');
    });

    const result = await runVerb(dir, ['--lane=stripe-live'], { env, timeout: VERB_TIMEOUT, cli: path.join(installed, 'dist', 'cli', 'run.js') });

    assert.strictEqual(result.timedOut, false, result.output);
    assert.strictEqual(result.status, 0, result.output);
    assert.strictEqual(fs.readFileSync(path.join(dir, 'lane-ran.txt'), 'utf8'), 'stripe-live', `the lane suite ran with its lane open\n${result.output}`);
    const forwarder = pidIn(pidFile);
    assert.ok(forwarder > 0, `the lane started its forwarder\n${result.output}`);
    await t.waitFor(() => assert.strictEqual(alive(forwarder), false, `the forwarder stopped with the run, pid ${forwarder}`), { timeout: SPAWN_TIMEOUT });
  });

  test('a path into the target\'s own suites is refused in one line naming its own run, and the target is left untouched', { timeout: VERB_CASE_TIMEOUT }, async () => {
    const { dir, installed } = consumerTarget({ 'test/mark.test.js': MARK_SUITE });
    const { env } = laneEnv();
    const before = targetFiles(dir);

    const result = await runVerb(dir, ['--lane=stripe-live', 'test/mark.test.js'], { env, timeout: VERB_TIMEOUT, cli: path.join(installed, 'dist', 'cli', 'run.js') });

    assert.strictEqual(result.timedOut, false, result.output);
    assert.strictEqual(result.status, 1, result.output);
    assert.ok(result.output.includes('run test/mark.test.js in its own omega test'), `the refusal names the fix\n${result.output}`);
    assert.deepStrictEqual(targetFiles(dir), before, `the target was neither scaffolded nor healed\n${result.output}`);
    assert.ok(!fs.existsSync(path.join(dir, 'suite-ran.txt')), 'no target suite ran');
    assert.ok(!fs.existsSync(path.join(dir, 'lane-ran.txt')), 'no lane suite ran');
  });
});
