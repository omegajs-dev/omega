/**
 * Boot smoke for @omega.js/backend's own run (`npm test` in packages/backend):
 * the target the self-test points at (the sandbox brand's backend, or the one
 * OMEGA_TEST_BOOT_PROJECT names) boots `omega.initialize()` inside the emulator,
 * the `omega_api` function is wired, and the hosting rewrite routes to it. The
 * home case runs when the project is one of the package's own (the bundled
 * fixture or the sandbox brand's backend), and skips for a consumer's.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess } = require('@omega.js/backend/test');
const { readRunFacts } = require('../../dist/vendor/devkit/test/run-facts.js');
const { readProcessTable } = require('../../dist/vendor/devkit/process-tree.js');
const { describeFamilyMember } = require('../../dist/cli/commands/emulator-orphans.js');
const { BUNDLED_FIXTURE, SANDBOX_TARGET } = require('../../dist/cli/commands/test-self.js');

/** Whether `inner` sits inside the folder `outer`. */
function isInside(outer, inner) {
  const relative = path.relative(outer, inner);
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}

/**
 * The value `name` had in the environment process `pid` started with, null when it had none
 * or the process is gone. The start is what counts: the door changes this suite's
 * `process.env` after it began, never the environment the runner handed it.
 */
function startedWith(pid, name) {
  try {
    if (process.platform === 'linux') {
      const pair = fs.readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0').find((entry) => entry.startsWith(`${name}=`));
      return pair === undefined ? null : pair.slice(name.length + 1);
    }
    const line = execFileSync('ps', ['-E', '-ww', '-o', 'command=', '-p', String(pid)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const values = [...line.matchAll(new RegExp(` ${name}=(\\S+)`, 'g'))];
    return values.length === 0 ? null : values[values.length - 1][1];
  } catch (error) {
    // A process that ended between the table and this read started with nothing it still holds.
    if (error.code === 'ENOENT' || error.status === 1) return null;
    throw error;
  }
}

describe('Boot smoke: fixture emulator + omega_api reachable', () => {
  test('omega_api-health-responds-over-hosting-rewrite', async () => {
    const { http } = await emulator();
    const response = await http.get('omega/health');
    assertSuccess(response, 'omega_api /health should respond through the emulator hosting rewrite');
  });

  test('manager-booted-in-functions-runtime', async () => {
    const { http } = await emulator();
    // /health is served by the omega_api function, which only exists if
    // omega.initialize() ran in the fixture's functions runtime. A success here
    // means the local @omega.js/backend (the workspace copy the fixture reaches) booted.
    const response = await http.get('omega/health');
    assertSuccess(response, 'omega.initialize() should have wired omega_api in the fixture functions runtime');
  });

  test('own-run-verb-and-its-emulator-workers-are-on-a-throwaway-home', { skip: process.platform === 'win32' ? 'Windows has no way to read another process\'s environment' : false }, async (t) => {
    const { config } = readRunFacts();
    const project = fs.realpathSync(config.projectDir);
    if (![BUNDLED_FIXTURE, SANDBOX_TARGET].some((own) => fs.existsSync(own) && fs.realpathSync(own) === project)) {
      return t.skip('the run is a consumer\'s, which keeps the real home');
    }
    // The runner hands every suite the verb's environment, so this suite started on the verb's home.
    const verbHome = startedWith(process.pid, 'OMEGA_HOME');
    const realHome = path.join(os.homedir(), '.omega');
    assert.ok(verbHome !== null && path.resolve(verbHome) !== realHome && !isInside(os.homedir(), verbHome), 'the verb runs on a throwaway OMEGA_HOME, never the one under HOME');

    // A request wakes a functions worker; one that started on the verb's home is one this run booted there.
    const { http } = await emulator();
    assertSuccess(await http.get('omega/health'), 'omega_api /health answers, so a functions worker is up');
    const workers = readProcessTable().filter((row) => describeFamilyMember(row.command) === 'functions worker');
    const onVerbHome = workers.filter((row) => startedWith(row.pid, 'OMEGA_HOME') === verbHome);
    assert.ok(onVerbHome.length > 0, `none of the ${workers.length} functions worker(s) on the machine started on the verb's throwaway home, so the emulator the run uses was not booted on it`);
  });
});
