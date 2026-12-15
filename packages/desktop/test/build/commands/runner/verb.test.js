// Build-layer tests for the runner command. Most behavior is platform-gated to Windows;
// on Mac they cover module shape, non-Windows error paths, GH_TOKEN errors and dispatch.
// The box config walk lives in config.test.js, install in install.test.js, start and
// restart in start.test.js.

// The suite may never act on a real box: runner.js freezes its home at require time,
// so the shared scratch redirect loads first. The guard case below pins it.
const { SCRATCH_HOME, SCRATCH_STARTUP_DIR } = require('../../../../dist/test/utils/runner-scratch.js');
const path = require('path');
const fs   = require('fs');
const assert = require('node:assert/strict');
const { describe, test, steps, mkTmp, ownEnv } = require('@omega.js/desktop/test');
const { ENV_FILE } = require('../../../../dist/vendor/devkit/env-file.js');
const { boxEnv, defaultHomeOn } = require('../../../lib/_box-env.js');

// The steps a test run hands an install. The cases here refuse before any of them runs.
const UNREACHED = Object.fromEntries(['_download', '_discoverOrgs', '_registerOrg']
  .map((name) => [name, async () => { throw new Error(`${name} was reached`); }]));

// A Windows box's runner homes, as the service and process rows Windows answers name them.
const OMEGA_HOME = 'C:\\Users\\me\\AppData\\Local\\omega-runner';
const EM_HOME    = 'C:\\Users\\me\\AppData\\Local\\em-runner';
const HOMES      = [OMEGA_HOME, EM_HOME];

// The `.runner` file GitHub's runner writes into its folder at registration.
const dotRunner = (agentName) => JSON.stringify({
  agentId: 7, agentName, poolId: 1, poolName: 'Default',
  serverUrl: 'https://pipelines.actions.githubusercontent.com/abc', gitHubUrl: 'https://github.com/acme', workFolder: '_work',
}, null, 2);

describe('runner command: Windows EV-token signing runner', () => {
  const step = steps();

  test('the suite can never touch a real box: RUNNER_HOME is a scratch under .temp', step((t) => {
    // If this fails, STOP: every mutating case below would act on the home
    // it names. Nothing here asserts a value the module computed for itself:
    // the point is that the redirect above won the race with the require.
    const runner = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'runner.js'));

    assert.strictEqual(runner.RUNNER_HOME, SCRATCH_HOME);
    assert.ok(runner.RUNNER_HOME.split(path.sep).includes('.temp'), `expected ${JSON.stringify(runner.RUNNER_HOME)} to sit under .temp`);

    // The Startup folder froze at require time the same way, and it is the
    // surface no home scopes: an unpinned one is the box's own.
    assert.strictEqual(runner.STARTUP_DIR, SCRATCH_STARTUP_DIR);
    assert.ok(runner.STARTUP_DIR.split(path.sep).includes('.temp'), `expected ${JSON.stringify(runner.STARTUP_DIR)} to sit under .temp`);

    // …and it is not the box's own home, by any of the names that home has.
    assert.notStrictEqual(runner.RUNNER_HOME, defaultHomeOn(t, 'win32', { LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local' }));
    assert.notStrictEqual(runner.RUNNER_HOME, defaultHomeOn(t, 'darwin'));
    for (const real of [process.env.LOCALAPPDATA, process.env.APPDATA].filter(Boolean)) {
      assert.strictEqual(runner.RUNNER_HOME.startsWith(real), false);
    }
  }));

  test('a test process is REFUSED against a home that is not a scratch: every mutating verb, whichever home is real and whatever its env says', step(async () => {
    // The backstop for the suite that forgets the redirect above: with a
    // test marker set, the mutating verbs will not touch a real home at all.
    const os = require('os');
    const jetpack = require('fs-jetpack');
    const runner = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'runner.js'));
    const runnerEnv = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'utils', 'runner-env.js'));

    const realish = path.join(os.homedir(), 'omega-runner-NOT-A-SCRATCH');
    jetpack.remove(realish);                                    // a RED run of this case is what would create it
    try {
      // Every verb that CHANGES the machine: stop kills real listeners under
      // the home.
      for (const sub of ['install', 'config', 'register-org', 'start', 'restart', 'stop', 'uninstall']) {
        // Neither env is an answer to "am I a test process": that is the process's own,
        // or a case could hand the guard an empty object and disarm it. With
        // OMEGA_RUNNER_FORCE, the platform gate is not what saves us either.
        for (const env of [{}, { OMEGA_RUNNER_FORCE: '1', OMEGA_ENVIRONMENT: 'production' }]) {
          let threw;
          try {
            await runner({ _: ['runner', sub, 'some-org'], _home: realish, env, _interactive: false });
          } catch (e) { threw = e; }
          assert.notStrictEqual(threw, undefined);
          assert.ok(threw.message.includes('OMEGA_ENVIRONMENT=testing'), `expected ${JSON.stringify(threw.message)} to include ${JSON.stringify('OMEGA_ENVIRONMENT=testing')}`);   // names the variable
          assert.ok(threw.message.includes(realish), `expected ${JSON.stringify(threw.message)} to include ${JSON.stringify(realish)}`);
        }
      }
      assert.strictEqual(jetpack.exists(realish), false);            // nothing was created

      // Read-only verbs are not the danger and stay usable.
      assert.strictEqual(runner.isScratchRunnerHome(SCRATCH_HOME), true);
      assert.strictEqual(runner.isScratchRunnerHome(realish), false);
      assert.strictEqual(runner.isScratchRunnerHome(os.tmpdir()), false);
      assert.strictEqual(runner.isScratchRunnerHome(mkTmp('omega-runner-home-')), true);

      // BOTH homes are checked, and the refusal names the one that is real:
      // the module-level RUNNER_HOME is the home whose `.env` was already
      // read into this process at require time.
      let threw;
      try {
        runnerEnv.assertTestSafeRunnerHome('runner install', SCRATCH_HOME, realish);
      } catch (e) { threw = e; }
      assert.notStrictEqual(threw, undefined);
      assert.ok(threw.message.includes(realish), `expected ${JSON.stringify(threw.message)} to include ${JSON.stringify(realish)}`);
      assert.ok(!threw.message.includes(SCRATCH_HOME), `expected ${JSON.stringify(threw.message)} not to include ${JSON.stringify(SCRATCH_HOME)}`);
      runnerEnv.assertTestSafeRunnerHome('runner install', SCRATCH_HOME, SCRATCH_HOME);   // both scratch: allowed
    } finally {
      jetpack.remove(realish);
    }
  }));

  // One case per name an `env` can point at a surface: the process's own surfaces are scratch
  // in both, so only the handed one can refuse. `stop` without OMEGA_RUNNER_FORCE: were the
  // guard gone, it would reach nothing of this machine.
  for (const [surface, name] of [['home', 'OMEGA_RUNNER_HOME'], ['Startup folder', 'OMEGA_RUNNER_STARTUP_DIR']]) {
    test(`a test run refuses a real ${surface} named by the env it is handed (${name})`, async () => {
      const runner = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'runner.js'));
      const realish = path.join(require('os').homedir(), `omega-runner-made-up-${process.pid}`);
      assert.strictEqual(runner.isScratchRunnerHome(realish), false);

      await assert.rejects(
        () => runner({ _: ['runner', 'stop'], env: { ...ownEnv(['OMEGA_RUNNER_FORCE']), [name]: realish }, _interactive: false }),
        (error) => error.message.startsWith(`Refusing \`runner stop\` against ${realish}:`),
      );
      assert.strictEqual(fs.existsSync(realish), false);
    });
  }

  test('a real module-level RUNNER_HOME refuses even when the call passes a scratch _home', step(() => {
    // RUNNER_HOME is frozen when the module is required, so this one needs
    // its own process: the box's shape exactly: a real home in the
    // environment, a test marker, and a caller that thinks `_home` saves it.
    const os = require('os');
    const jetpack = require('fs-jetpack');
    const { spawnSync } = require('child_process');

    const fakeProfile = path.join(os.homedir(), `omega-runner-fake-profile-${process.pid}`);
    const scratch = mkTmp('omega-runner-home-');
    const commandPath = path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'runner.js');
    try {
      const script = [
        `const runner = require(${JSON.stringify(commandPath)});`,
        `runner({ _: ['runner', 'install'], _home: ${JSON.stringify(scratch)}, _interactive: false })`,
        `  .then(() => process.stdout.write('RAN'))`,
        `  .catch((e) => process.stdout.write(e.message));`,
      ].join('\n');
      const out = spawnSync(process.execPath, ['-e', script], {
        encoding: 'utf8',
        env: {
          ...process.env,
          OMEGA_RUNNER_HOME:  fakeProfile,     // what the box has: a real home
          OMEGA_ENVIRONMENT:  'testing',
          OMEGA_RUNNER_FORCE: '1',             // the platform gate must not be what saves us
        },
      });

      assert.ok(out.stdout.includes('OMEGA_ENVIRONMENT=testing'), `expected ${JSON.stringify(out.stdout)} to include ${JSON.stringify('OMEGA_ENVIRONMENT=testing')}`);
      assert.ok(out.stdout.includes(fakeProfile), `expected ${JSON.stringify(out.stdout)} to include ${JSON.stringify(fakeProfile)}`);
      assert.ok(!out.stdout.includes('RAN'), `expected ${JSON.stringify(out.stdout)} not to include ${JSON.stringify('RAN')}`);
      assert.strictEqual(jetpack.exists(fakeProfile), false);
      assert.deepStrictEqual(jetpack.list(scratch) || [], []);      // and the scratch was not installed into either
    } finally {
      jetpack.remove(fakeProfile);
    }
  }));

  test('`status` reports the home the call passed, never the module-level RUNNER_HOME', step(() => {
    // `_home` is the whole redirect: a suite that points it at a scratch must
    // get a scratch, whatever home the module froze at require time. Two homes,
    // both real on disk, and only B's contents may show up in the output.
    const jetpack = require('fs-jetpack');
    const { spawnSync } = require('child_process');

    const homeA = mkTmp('omega-runner-home-a-');
    const homeB = mkTmp('omega-runner-home-b-');
    const commandPath = path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'runner.js');
    jetpack.write(path.join(homeA, 'config.json'), { registeredOrgs: ['org-in-a'] });
    jetpack.write(path.join(homeB, 'config.json'), { registeredOrgs: ['org-in-b'] });

    const script = [
      `const runner = require(${JSON.stringify(commandPath)});`,
      `runner({ _: ['runner', 'status'], _home: ${JSON.stringify(homeB)}, _interactive: false })`,
      `  .then(() => process.stdout.write('\\nRAN'))`,
      `  .catch((e) => process.stdout.write('\\nTHREW ' + e.message));`,
    ].join('\n');
    const out = spawnSync(process.execPath, ['-e', script], {
      encoding: 'utf8',
      env: {
        ...process.env,
        OMEGA_RUNNER_HOME:  homeA,           // the home the module freezes
        OMEGA_ENVIRONMENT:  'testing',
        OMEGA_RUNNER_FORCE: '1',             // status is Windows-only otherwise
      },
    });

    assert.ok(out.stdout.includes('RAN'), `expected ${JSON.stringify(out.stdout)} to include ${JSON.stringify('RAN')}`);
    assert.ok(out.stdout.includes(`omega-runner home: ${homeB}`), `expected ${JSON.stringify(out.stdout)} to include "omega-runner home: ${homeB}"`);
    assert.ok(out.stdout.includes(`Log: ${path.join(homeB, 'logs', 'runner.log')}`), `expected ${JSON.stringify(out.stdout)} to include "Log: ${path.join(homeB, 'logs', 'runner.log')}"`);
    assert.ok(out.stdout.includes('org-in-b'), `expected ${JSON.stringify(out.stdout)} to include ${JSON.stringify('org-in-b')}`);            // B's install record
    assert.ok(!out.stdout.includes(homeA), `expected ${JSON.stringify(out.stdout)} not to include ${JSON.stringify(homeA)}`);      // and not one word about A
    assert.ok(!out.stdout.includes('org-in-a'), `expected ${JSON.stringify(out.stdout)} not to include ${JSON.stringify('org-in-a')}`);
  }));

  test('`uninstall` tears down the home the call passed, leaving the module-level one whole', step(() => {
    // The destructive half of the same contract. Neither org dir carries a
    // config.cmd, so the deregistration roster is empty and nothing reaches
    // GitHub: what is left to prove is which home lost its tree.
    const os = require('os');
    const jetpack = require('fs-jetpack');
    const { spawnSync } = require('child_process');

    const homeA = mkTmp('omega-runner-home-a-');
    const homeB = mkTmp('omega-runner-home-b-');
    // The Startup folder is machine-wide: NEITHER home scopes it. It
    // gets a scratch of its own, or `uninstall` deletes the box's real
    // shortcuts.
    const startupDir = mkTmp('omega-runner-startup-');
    const host = os.hostname().toLowerCase();
    const commandPath = path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'runner.js');
    jetpack.write(path.join(homeA, 'config.json'), { registeredOrgs: ['org-in-a'] });
    jetpack.dir(path.join(homeA, 'actions-runner-org-in-a'));
    jetpack.write(path.join(homeB, 'config.json'), { registeredOrgs: ['org-in-b'] });
    jetpack.dir(path.join(homeB, 'actions-runner-org-in-b'));
    // Both, whichever home they read as: the sweep takes every
    // `omega-runner-*` in the folder it is given, which is the contract.
    jetpack.write(path.join(startupDir, `omega-runner-${host}-org-in-b.cmd`), '@echo off\r\n');
    jetpack.write(path.join(startupDir, `omega-runner-${host}-org-in-a.cmd`), '@echo off\r\n');

    const script = [
      `const runner = require(${JSON.stringify(commandPath)});`,
      `runner({ _: ['runner', 'uninstall'], _home: ${JSON.stringify(homeB)}, _interactive: false })`,
      `  .then(() => process.stdout.write('\\nRAN'))`,
      `  .catch((e) => process.stdout.write('\\nTHREW ' + e.message));`,
    ].join('\n');
    const out = spawnSync(process.execPath, ['-e', script], {
      encoding: 'utf8',
      env: {
        ...process.env,
        OMEGA_RUNNER_HOME:         homeA,
        OMEGA_RUNNER_STARTUP_DIR:  startupDir,
        OMEGA_ENVIRONMENT:         'testing',
        OMEGA_RUNNER_FORCE:        '1',
      },
    });

    assert.ok(out.stdout.includes('RAN'), `expected ${JSON.stringify(out.stdout)} to include ${JSON.stringify('RAN')}`);
    // B lost its install; only the logs dir the run's own tee wrote survives.
    assert.deepStrictEqual(jetpack.list(homeB), ['logs']);
    // A was never touched.
    assert.deepStrictEqual(jetpack.list(homeA).sort(), ['actions-runner-org-in-a', 'config.json']);
    // The sweep reached the scratch and nothing else. `removeRunnerStartupShortcut`
    // keeps its win32 early return, so off Windows the shortcuts survive:
    // what the seam proves on every platform is WHICH folder was listed.
    const sweptStartup = process.platform === 'win32'
      ? []
      : [`omega-runner-${host}-org-in-a.cmd`, `omega-runner-${host}-org-in-b.cmd`];
    assert.deepStrictEqual((jetpack.list(startupDir) || []).sort(), sweptStartup);
    // The surfaces no home and no seam can scope are not touched at all.
    assert.ok(out.stdout.includes('Test run: skipping the machine-wide sweeps (services, logon tasks, legacy homes).'), `expected ${JSON.stringify(out.stdout)} to include ${JSON.stringify('Test run: skipping the machine-wide sweeps (services, logon tasks, legacy homes).')}`);
  }));

  test('a test run refuses every mutating subcommand while the Startup dir is the real one', step(() => {
    // The round-4 hole, pinned: both homes scratch, and the run still swept
    // the box's real Startup folder because no home scopes it. Now the folder
    // is checked like a home: a non-scratch one refuses before anything runs.
    const os = require('os');
    const jetpack = require('fs-jetpack');
    const { spawnSync } = require('child_process');

    const scratch = mkTmp('omega-runner-home-');
    const realStartup = path.join(os.homedir(), 'omega-runner-startup-never-created');
    const commandPath = path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'runner.js');
    jetpack.write(path.join(scratch, 'config.json'), { registeredOrgs: ['org-in-scratch'] });
    jetpack.dir(path.join(scratch, 'actions-runner-org-in-scratch'));

    const script = [
      `const runner = require(${JSON.stringify(commandPath)});`,
      `runner({ _: ['runner', 'uninstall'], _home: ${JSON.stringify(scratch)}, _interactive: false })`,
      `  .then(() => process.stdout.write('\\nRAN'))`,
      `  .catch((e) => process.stdout.write('\\nTHREW ' + e.message));`,
    ].join('\n');
    const out = spawnSync(process.execPath, ['-e', script], {
      encoding: 'utf8',
      env: {
        ...process.env,
        OMEGA_RUNNER_HOME:         scratch,       // both homes scratch…
        OMEGA_RUNNER_STARTUP_DIR:  realStartup,   // …and the third surface real
        OMEGA_ENVIRONMENT:         'testing',
        OMEGA_RUNNER_FORCE:        '1',
      },
    });

    assert.ok(out.stdout.includes('THREW'), `expected ${JSON.stringify(out.stdout)} to include ${JSON.stringify('THREW')}`);
    assert.ok(!out.stdout.includes('RAN'), `expected ${JSON.stringify(out.stdout)} not to include ${JSON.stringify('RAN')}`);
    assert.ok(out.stdout.includes(realStartup), `expected ${JSON.stringify(out.stdout)} to include ${JSON.stringify(realStartup)}`);                  // names the offender
    assert.ok(out.stdout.includes('OMEGA_RUNNER_STARTUP_DIR'), `expected ${JSON.stringify(out.stdout)} to include ${JSON.stringify('OMEGA_RUNNER_STARTUP_DIR')}`);   // and the seam that fixes it
    // The refusal wrote nothing: the scratch home is whole and the real
    // Startup path was never so much as created.
    assert.deepStrictEqual(jetpack.list(scratch).sort(), ['actions-runner-org-in-scratch', 'config.json']);
    assert.strictEqual(jetpack.exists(realStartup), false);
  }));

  test('`monitor` lists the orgs of the home the call passed, not the module-level one', step(() => {
    // monitor tails forever by design, so the child is killed once it has
    // printed its roster: the block it prints on start is the whole
    // assertion, and it comes from that home's config.json.
    const jetpack = require('fs-jetpack');
    const { spawnSync } = require('child_process');

    const homeA = mkTmp('omega-runner-home-a-');
    const homeB = mkTmp('omega-runner-home-b-');
    const commandPath = path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'runner.js');
    jetpack.write(path.join(homeA, 'config.json'), { registeredOrgs: ['org-in-a'] });
    jetpack.write(path.join(homeB, 'config.json'), { registeredOrgs: ['org-in-b'] });

    const script = [
      `const runner = require(${JSON.stringify(commandPath)});`,
      // `file` so the roster is the only thing the log path can affect.
      `runner({ _: ['runner', 'monitor'], file: ${JSON.stringify(path.join(homeB, 'omega-signing.log'))}, _home: ${JSON.stringify(homeB)} });`,
    ].join('\n');
    const out = spawnSync(process.execPath, ['-e', script], {
      encoding: 'utf8',
      timeout:  8000,                        // it never exits on its own (the Windows process scan is slow)
      env: {
        ...process.env,
        OMEGA_RUNNER_HOME: homeA,
        OMEGA_ENVIRONMENT: 'testing',
      },
    });

    assert.ok(out.stdout.includes('Monitoring signing requests across 1 org(s)'), `expected ${JSON.stringify(out.stdout)} to include ${JSON.stringify('Monitoring signing requests across 1 org(s)')}`);
    assert.ok(out.stdout.includes('org-in-b'), `expected ${JSON.stringify(out.stdout)} to include ${JSON.stringify('org-in-b')}`);
    assert.ok(!out.stdout.includes('org-in-a'), `expected ${JSON.stringify(out.stdout)} not to include ${JSON.stringify('org-in-a')}`);
    assert.ok(!out.stdout.includes(homeA), `expected ${JSON.stringify(out.stdout)} not to include ${JSON.stringify(homeA)}`);
  }));

  test('runner command exports a function', step(() => {
    const mod = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'runner.js'));
    assert.strictEqual(typeof mod, 'function');
    assert.strictEqual(Array.isArray(mod.RUNNER_LABELS), true);
    assert.ok(mod.RUNNER_LABELS.includes('self-hosted'), `expected ${JSON.stringify(mod.RUNNER_LABELS)} to include ${JSON.stringify('self-hosted')}`);
    assert.ok(mod.RUNNER_LABELS.includes('windows'), `expected ${JSON.stringify(mod.RUNNER_LABELS)} to include ${JSON.stringify('windows')}`);
    assert.ok(mod.RUNNER_LABELS.includes('ev-token'), `expected ${JSON.stringify(mod.RUNNER_LABELS)} to include ${JSON.stringify('ev-token')}`);
  }));

  test('runner pinned actions/runner version is set', step(() => {
    const mod = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'runner.js'));
    assert.strictEqual(typeof mod.ACTIONS_RUNNER_VERSION, 'string');
    assert.match(mod.ACTIONS_RUNNER_VERSION, /^\d+\.\d+\.\d+$/);
  }));

  test('runner unknown subcommand throws', step(async () => {
    const runner = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'runner.js'));
    let threw;
    try {
      await runner({ _: ['runner', 'banana'] });
    } catch (e) { threw = e; }
    assert.notStrictEqual(threw, undefined);
    assert.match(threw.message, /Unknown runner subcommand/);
  }));

  test('runner install on non-Windows refuses without override: against the scratch home, with no token anywhere', step(async () => {
    // The home is the suite's scratch, its .env carries no token, and the
    // environment handed to the walk carries none either: there is no path
    // left where a real token can reach this case.
    const jetpack = require('fs-jetpack');
    const runner = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'runner.js'));

    jetpack.write(path.join(SCRATCH_HOME, ENV_FILE), 'GH_TOKEN=""\n');

    let threw;
    try {
      await runner({ _: ['runner', 'install'], _home: SCRATCH_HOME, env: boxEnv({ OMEGA_RUNNER_FORCE: '' }), _interactive: false, ...UNREACHED });
    } catch (e) { threw = e; }

    assert.notStrictEqual(threw, undefined);
    // Off Windows the platform check wins; on the box the missing-token
    // refusal does. Either way nothing was installed.
    assert.match(threw.message, process.platform === 'win32' ? /GH_TOKEN/ : /only runs on Windows/);
    assert.strictEqual(jetpack.exists(path.join(SCRATCH_HOME, '_template')), false);
    assert.strictEqual(jetpack.exists(path.join(SCRATCH_HOME, 'config.json')), false);
  }));

  test('runner register-org without org throws clear error', step(async () => {
    const runner = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'runner.js'));
    let threw;
    try {
      await runner({ _: ['runner', 'register-org'], env: boxEnv() });   // no org
    } catch (e) { threw = e; }

    assert.notStrictEqual(threw, undefined);
    assert.match(threw.message, /Usage:.*register-org/);
  }));

  test('runner install without GH_TOKEN throws: off a TTY, naming the key, nothing registered', step(async () => {
    const jetpack = require('fs-jetpack');
    const runner = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'runner.js'));

    jetpack.write(path.join(SCRATCH_HOME, ENV_FILE), 'GH_TOKEN=""\n');   // and the home has none saved either

    let threw;
    // The platform gate passes: the TOKEN check is what must fire.
    try {
      await runner({ _: ['runner', 'install'], _home: SCRATCH_HOME, env: boxEnv({}), _interactive: false, ...UNREACHED });
    } catch (e) { threw = e; }

    assert.notStrictEqual(threw, undefined);
    assert.ok(threw.message.includes('GH_TOKEN'), `expected ${JSON.stringify(threw.message)} to include ${JSON.stringify('GH_TOKEN')}`);
    assert.ok(threw.message.includes('no terminal to ask in'), `expected ${JSON.stringify(threw.message)} to include ${JSON.stringify('no terminal to ask in')}`);
    // Off a TTY it refuses BEFORE it acts: no download, no registration.
    assert.strictEqual(jetpack.exists(path.join(SCRATCH_HOME, '_template')), false);
    assert.strictEqual(jetpack.exists(path.join(SCRATCH_HOME, 'config.json')), false);
  }));

  test('GH_TOKEN error message recommends admin:org (not manage_runners:org)', step(() => {
    // manage_runners:org would not do: GitHub's runner-registration endpoint requires admin:org for classic PATs.
    const fs = require('fs');
    const src = fs.readFileSync(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'runner.js'), 'utf8');
    assert.ok(src.includes('admin:org'), `expected ${JSON.stringify(src)} to include ${JSON.stringify('admin:org')}`);
    assert.doesNotMatch(src, /lacks manage_runners:org/);
  }));

  test('downloadActionsRunner uses Expand-Archive on Windows + tar fallback elsewhere', step(() => {
    // 1.2.36+ uses PowerShell Expand-Archive on Windows because Git-for-Windows'
    // GNU tar misinterprets `C:\...` paths as `host:path`. tar still used on
    // mac/linux for the framework-dev path.
    const fs = require('fs');
    const src = fs.readFileSync(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'runner.js'), 'utf8');
    assert.ok(src.includes('Expand-Archive'), `expected ${JSON.stringify(src)} to include ${JSON.stringify('Expand-Archive')}`);                   // Windows path present
    assert.ok(src.includes("spawnSync('tar', ['-xf'"), `expected ${JSON.stringify(src)} to include ${JSON.stringify("spawnSync('tar', ['-xf'")}`);          // unix fallback present
    assert.ok(src.includes("process.platform === 'win32'"), `expected ${JSON.stringify(src)} to include ${JSON.stringify("process.platform === 'win32'")}`);     // platform fork present
  }));

  test('tar can extract a real Windows actions/runner zip (smoke)', step(async (t) => {
    // tar against a tiny fixture zip in actions/runner's layout, built on disk
    // (no GitHub pull). tar is the non-Windows extraction path: macOS's bsdtar
    // reads zip, Linux's GNU tar does not, and Windows extracts with
    // Expand-Archive, never tar. So the case runs on macOS only.
    if (process.platform === 'linux') {
      return t.skip('GNU tar on Linux does not support zip: the tar path is the non-Windows framework-dev one');
    }
    if (process.platform === 'win32') {
      return t.skip('Windows extracts with Expand-Archive, never tar: a Git-for-Windows GNU tar on PATH cannot take a C:\\ path');
    }

    const fs = require('fs');
    const { spawnSync } = require('child_process');

    // Skip if tar isn't on PATH for any reason.
    const which = spawnSync(process.platform === 'win32' ? 'where' : 'which', ['tar']);
    if (which.status !== 0) {
      return t.skip('tar not found on PATH');
    }

    // Build a minimal zip via Node: uses the same standard zip container that
    // actions/runner ships. We're testing that tar's zip support works at all.
    // Smallest valid zip = 22-byte EOCD with no entries.
    const tmp = mkTmp('desktop-tar-test-');
    const zipPath = path.join(tmp, 'empty.zip');
    // EOCD signature (PK\x05\x06) + 18 zero bytes = empty valid zip
    const eocd = Buffer.from([0x50, 0x4B, 0x05, 0x06, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    fs.writeFileSync(zipPath, eocd);

    const r = spawnSync('tar', ['-xf', zipPath, '-C', tmp]);

    assert.strictEqual(r.status, 0);
  }));

  test('downloadActionsRunner uses curl + size validation (not wonderful-fetch buffer)', step(() => {
    // wonderful-fetch can answer a ~224MB buffer tar cannot extract, so curl
    // writes the archive and its size is checked.
    const fs = require('fs');
    const src = fs.readFileSync(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'runner.js'), 'utf8');
    assert.ok(src.includes("spawnSync('curl'"), `expected ${JSON.stringify(src)} to include ${JSON.stringify("spawnSync('curl'")}`);
    assert.ok(src.includes('1024 * 1024'), `expected ${JSON.stringify(src)} to include ${JSON.stringify('1024 * 1024')}`);                  // size sanity check
    assert.ok(!src.includes("require('wonderful-fetch')"), `expected ${JSON.stringify(src)} not to include ${JSON.stringify("require('wonderful-fetch')")}`);
  }));

  test('per-org state reads the runner dir + Startup shortcut out of a fake runner home', step(() => {
    // What `monitor` and `status` both report: is this org registered on disk,
    // does it auto-start at logon, is a listener alive. No Scheduled Tasks.
    const jetpack = require('fs-jetpack');
    const runner = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'runner.js'));

    const home       = mkTmp('omega-runner-home-');
    const startupDir = mkTmp('omega-runner-startup-');

    const before = runner.orgRunnerState('omegajs-dev', { home, startupDir });
    assert.strictEqual(before.dir, path.join(home, 'actions-runner-omegajs-dev'));
    assert.strictEqual(before.installed, false);
    assert.strictEqual(before.autoStart, false);
    assert.strictEqual(before.state, 'NOT_INSTALLED');

    // Register: the per-org runner dir lands, then its Startup shortcut.
    jetpack.dir(before.dir);
    assert.strictEqual(runner.orgRunnerState('omegajs-dev', { home, startupDir }).state, 'STOPPED');

    jetpack.write(path.join(startupDir, `${before.name}.cmd`), '@echo off\r\n');
    const after = runner.orgRunnerState('omegajs-dev', { home, startupDir });
    assert.strictEqual(after.installed, true);
    assert.strictEqual(after.autoStart, true);
    // No Runner.Listener.exe under a temp dir on any platform.
    assert.deepStrictEqual(after.listeners, []);
    assert.strictEqual(after.state, 'STOPPED');
  }));

  test('monitor lists every registered org with its state (no Scheduled Tasks)', step(() => {
    // Run with an org registered: only then does monitor reach its state read,
    // where a call to a helper that does not exist would throw.
    const jetpack = require('fs-jetpack');
    const runner = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'runner.js'));

    const home       = mkTmp('omega-runner-home-');
    const startupDir = mkTmp('omega-runner-startup-');

    jetpack.write(path.join(home, 'config.json'), { registeredOrgs: ['omegajs-dev', 'ITW-Creative-Works'] });
    jetpack.dir(path.join(home, 'actions-runner-omegajs-dev'));

    const states = runner.monitorOrgStates({ home, startupDir, env: {} });
    assert.strictEqual(states.length, 2);
    assert.deepStrictEqual(states.map((s) => s.org), ['omegajs-dev', 'ITW-Creative-Works']);
    assert.strictEqual(states[0].state, 'STOPPED');
    assert.strictEqual(states[1].state, 'NOT_INSTALLED');

    // OMEGA_RUNNER_ORGS narrows the roster the same way install does.
    const filtered = runner.monitorOrgStates({ home, startupDir, env: { OMEGA_RUNNER_ORGS: 'OMEGAJS-DEV' } });
    assert.deepStrictEqual(filtered.map((s) => s.org), ['omegajs-dev']);
  }));

  test('only the actions.runner services whose program sits in a runner home are omega\'s, quoted and in any letter case', () => {
    const runner = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'runner.js'));
    const rows = [
      { name: 'actions.runner.acme.omega-runner-box-acme', path: `"${OMEGA_HOME}\\actions-runner-acme\\bin\\RunnerService.exe"` },
      { name: 'actions.runner.zed.em-runner-box-zed',      path: 'c:\\users\\ME\\appdata\\local\\EM-RUNNER\\actions-runner-zed\\bin\\RunnerService.exe' },
      { name: 'actions.runner.other.build-box-1',          path: '"D:\\ci\\runner\\bin\\RunnerService.exe"' },
    ];

    assert.deepStrictEqual(runner.runnerServicesUnder(rows, HOMES).sort(), [
      'actions.runner.acme.omega-runner-box-acme',
      'actions.runner.zed.em-runner-box-zed',
    ]);
  });

  test('a service whose path Windows leaves empty is never omega\'s', () => {
    const runner = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'runner.js'));
    const rows = [
      { name: 'actions.runner.other.blank', path: '' },
      { name: 'actions.runner.other.none',  path: null },
      { name: 'actions.runner.acme.omega-runner-box-acme', path: `${OMEGA_HOME}\\actions-runner-acme\\bin\\RunnerService.exe` },
    ];

    assert.deepStrictEqual(runner.runnerServicesUnder(rows, HOMES), ['actions.runner.acme.omega-runner-box-acme']);
  });

  test('a home claims no service or process in a sibling folder that only starts with its name', () => {
    const runner = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'runner.js'));
    const home = 'C:\\x\\omega-runner';
    const services = [
      { name: 'actions.runner.acme.ours',   path: '"C:\\x\\omega-runner\\actions-runner-acme\\bin\\RunnerService.exe"' },
      { name: 'actions.runner.acme.theirs', path: '"C:\\x\\omega-runner-2\\actions-runner-acme\\bin\\RunnerService.exe"' },
    ];
    const processes = [
      { pid: 21, name: 'Runner.Listener.exe', path: 'C:\\x\\omega-runner\\actions-runner-acme\\bin\\Runner.Listener.exe',   commandLine: '"C:\\x\\omega-runner\\actions-runner-acme\\bin\\Runner.Listener.exe" run' },
      { pid: 22, name: 'Runner.Listener.exe', path: 'C:\\x\\omega-runner-2\\actions-runner-acme\\bin\\Runner.Listener.exe', commandLine: '"C:\\x\\omega-runner-2\\actions-runner-acme\\bin\\Runner.Listener.exe" run' },
    ];

    assert.deepStrictEqual(runner.runnerServicesUnder(services, [home]), ['actions.runner.acme.ours']);
    assert.deepStrictEqual(runner.runnerProcessesUnder(processes, [home]).map((row) => row.pid), [21]);
  });

  test('uninstall builds its deregistration roster from the runner dirs on disk', step(() => {
    // Off config.json deliberately: a half-finished install leaves per-org
    // directories config.json never recorded, and those are exactly the ones
    // that strand an orphaned runner in the org.
    const jetpack = require('fs-jetpack');
    const runner = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'runner.js'));

    const home = mkTmp('omega-runner-home-');
    jetpack.write(path.join(home, 'actions-runner-foo', 'config.cmd'), 'rem foo');
    jetpack.dir(path.join(home, 'actions-runner-bar'));                       // no config.cmd: nothing to remove with
    jetpack.write(path.join(home, '_template', 'config.cmd'), 'rem template'); // never registered against an org
    jetpack.write(path.join(home, 'config.json'), { registeredOrgs: ['gone'] });

    const roster = runner.listOrgRunnerDirs(home);
    assert.deepStrictEqual(roster.map((r) => r.org), ['foo']);
    assert.strictEqual(roster[0].dir, path.join(home, 'actions-runner-foo'));
    assert.strictEqual(roster[0].configCmd, path.join(home, 'actions-runner-foo', 'config.cmd'));

    assert.deepStrictEqual(runner.listOrgRunnerDirs(path.join(home, 'does-not-exist')), []);
  }));

  test('uninstall runs config.cmd remove per org dir, with that dir as cwd', step(async () => {
    const jetpack = require('fs-jetpack');
    const runner = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'runner.js'));

    const home = mkTmp('omega-runner-home-');

    jetpack.write(path.join(home, 'actions-runner-foo', 'config.cmd'), 'rem foo');
    jetpack.write(path.join(home, 'actions-runner-baz', 'config.cmd'), 'rem baz');

    const calls = [];
    const result = await runner.deregisterOrgRunners({
      home,
      env: boxEnv(),
      getRemoveToken: async (org) => `tok-${org}`,
      exec: (cmd, args, cwd) => { calls.push({ cmd, args, cwd }); return { status: 0 }; },
    });

    assert.deepStrictEqual(result.deregistered, ['baz', 'foo']);
    assert.deepStrictEqual(result.failed, []);
    assert.strictEqual(calls.length, 2);
    // cmd.exe /c: a .cmd file cannot be spawned directly by CreateProcess.
    assert.strictEqual(calls[1].cmd, 'cmd.exe');
    assert.deepStrictEqual(calls[1].args, [
      '/c', path.join(home, 'actions-runner-foo', 'config.cmd'), 'remove', '--token', 'tok-foo',
    ]);
    assert.strictEqual(calls[1].cwd, path.join(home, 'actions-runner-foo'));
  }));

  test('a failed config.cmd remove keeps that org for a later uninstall to retry', step(async () => {
    const jetpack = require('fs-jetpack');
    const runner = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'runner.js'));

    const home = mkTmp('omega-runner-home-');

    jetpack.write(path.join(home, 'actions-runner-foo', 'config.cmd'), 'rem foo');
    jetpack.write(path.join(home, 'actions-runner-baz', 'config.cmd'), 'rem baz');

    const result = await runner.deregisterOrgRunners({
      home,
      env: boxEnv(),
      getRemoveToken: async (org) => `tok-${org}`,
      // baz removes cleanly; foo exits 1: it is STILL registered on GitHub.
      exec: (cmd, args, cwd) => ({ status: cwd.endsWith('actions-runner-foo') ? 1 : 0 }),
    });

    assert.deepStrictEqual(result.deregistered, ['baz']);
    assert.deepStrictEqual(result.failed.map((f) => f.org), ['foo']);
    // The directory holding the registration has to survive, or the retry
    // has no config.cmd to remove with.
    assert.strictEqual(result.failed[0].dir, path.join(home, 'actions-runner-foo'));
  }));

  test('without GH_TOKEN, deregistration is skipped loudly rather than half-run', step(async () => {
    const jetpack = require('fs-jetpack');
    const runner = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'runner.js'));

    const home = mkTmp('omega-runner-home-');

    jetpack.write(path.join(home, 'actions-runner-foo', 'config.cmd'), 'rem foo');

    let called = false;
    const result = await runner.deregisterOrgRunners({
      home,
      env: boxEnv({}),
      exec: () => { called = true; return { status: 0 }; },
    });

    assert.deepStrictEqual(result.deregistered, []);
    assert.strictEqual(called, false);
    // Not deregistered means the directory stays, so a later run can retry.
    assert.deepStrictEqual(result.failed.map((f) => f.org), ['foo']);
  }));

  test('a runner process whose path cannot be read is never in the list to kill', () => {
    // Windows hides the path of another account's process, so nothing ties it to a home.
    const runner = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'runner.js'));
    const listener = `${OMEGA_HOME}\\actions-runner-acme\\bin\\Runner.Listener.exe`;
    const rows = [
      { pid: 11, name: 'Runner.Listener.exe', path: null, commandLine: null },
      { pid: 12, name: 'Runner.Worker.exe',   path: '',   commandLine: '' },
      { pid: 13, name: 'Runner.Listener.exe', path: listener, commandLine: `"${listener}" run` },
    ];

    assert.deepStrictEqual(runner.runnerProcessesUnder(rows, HOMES).map((row) => row.pid), [13]);
  });

  test('each runner left alone for its unreadable path is named by its PID, whatever the letter case of its image', () => {
    const runner = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'runner.js'));
    const listener = `${OMEGA_HOME}\\actions-runner-acme\\bin\\Runner.Listener.exe`;
    const rows = [
      { pid: 51, name: 'runner.listener.EXE', path: null, commandLine: null },
      { pid: 52, name: 'Runner.Listener.exe', path: listener, commandLine: `"${listener}" run` },
    ];
    const lines = [];

    runner.reportUnreadableRunners(rows, { log: (line) => lines.push(line) });

    assert.deepStrictEqual(lines, ['Left alone: PID 51, a runner of another account (its path cannot be read)']);
  });

  test('a node.exe running watcher.js is killed only when that watcher.js sits in a runner home', () => {
    const runner = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'runner.js'));
    const node = 'C:\\Program Files\\nodejs\\node.exe';
    const rows = [
      { pid: 31, name: 'node.exe', path: node, commandLine: `"${node}" D:\\app\\watcher.js` },
      { pid: 32, name: 'node.exe', path: node, commandLine: `"${node}" "${EM_HOME}\\watcher\\watcher.js"` },
    ];

    assert.deepStrictEqual(runner.runnerProcessesUnder(rows, HOMES).map((row) => row.pid), [32]);
  });

  test('a cmd.exe is killed only when the run.cmd it wraps sits in a runner home', () => {
    const runner = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'runner.js'));
    const cmd = 'C:\\WINDOWS\\system32\\cmd.exe';
    const rows = [
      { pid: 41, name: 'cmd.exe', path: cmd, commandLine: `${cmd} /c ""${OMEGA_HOME}\\actions-runner-acme\\run.cmd""` },
      { pid: 42, name: 'cmd.exe', path: cmd, commandLine: `${cmd} /c ""D:\\ci\\runner\\run.cmd""` },
    ];

    assert.deepStrictEqual(runner.runnerProcessesUnder(rows, HOMES).map((row) => row.pid), [41]);
  });

  test('C:\\actions-runners whose runner is registered under another agent name is no em runner home', () => {
    const jetpack = require('fs-jetpack');
    const runner = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'runner.js'));
    const dir = mkTmp('actions-runners-');
    jetpack.write(path.join(dir, 'actions-runner-acme', '.runner'), dotRunner('build-box-1'));

    assert.strictEqual(runner.isEmRunnerHome(dir), false);
  });

  test('C:\\actions-runners whose runner is registered as em-runner-* is an em runner home, byte order mark or not', () => {
    const jetpack = require('fs-jetpack');
    const runner = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'runner.js'));
    const plain = mkTmp('actions-runners-');
    const marked = mkTmp('actions-runners-');
    jetpack.write(path.join(plain, 'actions-runner-acme', '.runner'), dotRunner('em-runner-host-acme'));
    jetpack.write(path.join(marked, 'actions-runner-acme', '.runner'), `\uFEFF${dotRunner('em-runner-host-acme')}`);

    assert.strictEqual(runner.isEmRunnerHome(plain), true);
    assert.strictEqual(runner.isEmRunnerHome(marked), true);
  });

  // the box's shape: a token IS set
  test('a test run refuses to deregister without an injected seam', step(async () => {
    // The default path mints a REAL removal token with GH_TOKEN and runs each
    // org dir's own config.cmd: the box's registrations, gone. Neither is
    // scoped by a home, so the seam is the only thing between a test and
    // GitHub, and its absence has to be a refusal rather than a request.
    const jetpack = require('fs-jetpack');
    const runner = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'runner.js'));

    const home = mkTmp('omega-runner-home-');
    const marker = path.join(home, 'config-cmd-ran.txt');

    // A config.cmd that leaves proof if anything ever executes it.
    jetpack.write(path.join(home, 'actions-runner-foo', 'config.cmd'), `@echo off\r\necho ran > "${marker}"\r\n`);

    let threw;
    try {
      await runner.deregisterOrgRunners({ home, env: boxEnv() });             // no exec, no getRemoveToken
    } catch (e) { threw = e; }

    assert.notStrictEqual(threw, undefined);
    assert.ok(threw.message.includes('exec'), `expected ${JSON.stringify(threw.message)} to include ${JSON.stringify('exec')}`);
    assert.ok(threw.message.includes('getRemoveToken'), `expected ${JSON.stringify(threw.message)} to include ${JSON.stringify('getRemoveToken')}`);
    assert.ok(threw.message.includes('test run'), `expected ${JSON.stringify(threw.message)} to include ${JSON.stringify('test run')}`);
    assert.strictEqual(jetpack.exists(marker), false);            // config.cmd never ran

    // `exec` alone does not disarm it while a token is set: the default
    // `getRemoveToken` would still mint a real removal token.
    let threwExecOnly;
    try {
      await runner.deregisterOrgRunners({ home, env: boxEnv(), exec: () => ({ status: 0 }) });
    } catch (e) { threwExecOnly = e; }
    assert.notStrictEqual(threwExecOnly, undefined);
    assert.ok(threwExecOnly.message.includes('getRemoveToken'), `expected ${JSON.stringify(threwExecOnly.message)} to include ${JSON.stringify('getRemoveToken')}`);
    assert.strictEqual(jetpack.exists(marker), false);

    // An empty roster is not a refusal: there is nothing to deregister.
    assert.deepStrictEqual(await runner.deregisterOrgRunners({ home: mkTmp('omega-runner-home-'), env: boxEnv() }), { deregistered: [], failed: [] });
  }));

  test('a listener in session 0 is a warning state, not a healthy RUNNING', step(() => {
    // Session 0 has no desktop and its own (empty) certificate store, so a
    // runner there picks up jobs and then fails every one of them.
    const jetpack = require('fs-jetpack');
    const runner = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'runner.js'));

    const home       = mkTmp('omega-runner-home-');
    const startupDir = mkTmp('omega-runner-startup-');

    jetpack.dir(path.join(home, 'actions-runner-foo'));

    const healthy = runner.orgRunnerState('foo', {
      home, startupDir,
      listListeners: () => [{ pid: 11, sessionId: 1, execPath: 'C:\\x\\Runner.Listener.exe' }],
    });
    assert.strictEqual(healthy.state, 'RUNNING');
    assert.strictEqual(healthy.sessionZero, false);

    const blind = runner.orgRunnerState('foo', {
      home, startupDir,
      listListeners: () => [{ pid: 12, sessionId: 0, execPath: 'C:\\x\\Runner.Listener.exe' }],
    });
    assert.strictEqual(blind.state, 'SESSION_0');
    assert.strictEqual(blind.sessionZero, true);

    const lines = runner.orgRunnerStateLines(blind);
    assert.ok(lines[0].includes('SESSION_0'), `expected ${JSON.stringify(lines[0])} to include ${JSON.stringify('SESSION_0')}`);
    assert.ok(lines[0].includes('⚠'), `expected ${JSON.stringify(lines[0])} to include ${JSON.stringify('⚠')}`);
    assert.ok(lines[1].includes('PID=12'), `expected ${JSON.stringify(lines[1])} to include ${JSON.stringify('PID=12')}`);
    assert.ok(lines[1].includes('session=0'), `expected ${JSON.stringify(lines[1])} to include ${JSON.stringify('session=0')}`);
    assert.ok(lines[1].includes('cannot see CurrentUser\\My cert store'), `expected ${JSON.stringify(lines[1])} to include ${JSON.stringify('cannot see CurrentUser\\My cert store')}`);
  }));

  test('status and monitor render the per-org block from ONE derivation', step(() => {
    // The drift this closes: status scanned processes itself while monitor
    // asked a pair of Scheduled-Task helpers that did not exist.
    const jetpack = require('fs-jetpack');
    const runner = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'runner.js'));

    const home       = mkTmp('omega-runner-home-');
    const startupDir = mkTmp('omega-runner-startup-');

    jetpack.write(path.join(home, 'config.json'), { registeredOrgs: ['foo', 'bar'] });
    jetpack.dir(path.join(home, 'actions-runner-foo'));
    jetpack.write(path.join(startupDir, `${runner.orgRunnerState('foo', { home, startupDir }).name}.cmd`), '@echo off\r\n');

    const report = runner.orgRunnerReport({
      home, startupDir, env: {},
      listListeners: (dir) => (dir.endsWith('actions-runner-foo')
        ? [{ pid: 99, sessionId: 1, execPath: 'C:\\x\\Runner.Listener.exe' }]
        : []),
    });

    assert.deepStrictEqual(report.map((r) => r.state.org), ['foo', 'bar']);
    assert.strictEqual(report[0].state.state, 'RUNNING');
    assert.ok(report[0].lines[0].includes('auto-starts at logon'), `expected ${JSON.stringify(report[0].lines[0])} to include ${JSON.stringify('auto-starts at logon')}`);
    assert.ok(report[0].lines[1].includes('PID=99'), `expected ${JSON.stringify(report[0].lines[1])} to include ${JSON.stringify('PID=99')}`);
    // bar is registered in config.json but nothing was ever laid down for it.
    assert.strictEqual(report[1].state.state, 'NOT_INSTALLED');
    assert.strictEqual(report[1].lines.length, 1);
    assert.ok(report[1].lines[0].includes('no Startup shortcut'), `expected ${JSON.stringify(report[1].lines[0])} to include ${JSON.stringify('no Startup shortcut')}`);
  }));

  test('RUNNER_HOME resolves per platform (%LOCALAPPDATA% on Windows, <cwd>/.gh-runners elsewhere)', step((t) => {
    const os = require('os');

    // Windows: per-user, under %LOCALAPPDATA%: the whole reason install
    // needs no admin. Falls back to the profile path when the var is unset.
    assert.strictEqual(defaultHomeOn(t, 'win32', { LOCALAPPDATA: path.join('C:', 'Users', 'ian', 'AppData', 'Local') }), path.join('C:', 'Users', 'ian', 'AppData', 'Local', 'omega-runner'));
    assert.strictEqual(defaultHomeOn(t, 'win32'), path.join(os.homedir(), 'AppData', 'Local', 'omega-runner'));

    // Everywhere else (framework dev only: the runner itself is Windows-only).
    assert.strictEqual(defaultHomeOn(t, 'darwin'), path.join(process.cwd(), '.gh-runners'));
    assert.strictEqual(defaultHomeOn(t, 'linux'), path.join(process.cwd(), '.gh-runners'));
  }));

  test('config.cmd spawn uses inherited stdio (so --runasservice actually creates the service)', step(() => {
    const fs = require('fs');
    const src = fs.readFileSync(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'runner.js'), 'utf8');
    // Inherit, NOT pipe: actions/runner's --runasservice silently skips service
    // install when stdout/stderr are piped (it can't see a console).
    assert.ok(src.includes("stdio:    'inherit'"), `expected ${JSON.stringify(src)} to include ${JSON.stringify("stdio:    'inherit'")}`);
    assert.ok(src.includes('null (killed)'), `expected ${JSON.stringify(src)} to include ${JSON.stringify('null (killed)')}`);                       // surfaces kill status meaningfully
  }));

  test('config.cmd invoked via cmd.exe /c (not shell:true) to avoid Node DEP0190', step(() => {
    const fs = require('fs');
    const src = fs.readFileSync(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'runner.js'), 'utf8');
    assert.ok(src.includes("spawnSync('cmd.exe', ['/c', configCmd"), `expected ${JSON.stringify(src)} to include ${JSON.stringify("spawnSync('cmd.exe', ['/c', configCmd")}`);
    // shell:true is gone from registerOrg's spawnSync (other places may still use it)
    assert.doesNotMatch(src, /spawnSync\(configCmd[^)]*shell:\s*true/s);
  }));

  test('the legacy em-runner homes are found from the environment, never the current home', step(() => {
    // An upgraded box still runs `em runner`'s install out of
    // %LOCALAPPDATA%\em-runner (C:\actions-runners before that). Those are
    // what uninstall tears down and status names: unless one of them IS
    // the current home, which is the omega install and not a leftover.
    const runner = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'runner.js'));
    const sep    = path.win32.sep;
    const env    = { LOCALAPPDATA: ['C:', 'Users', 'ian', 'AppData', 'Local'].join(sep), SystemDrive: 'C:' };
    const emHome = [env.LOCALAPPDATA, 'em-runner'].join(sep);
    const cHome  = ['C:', 'actions-runners'].join(sep);
    const home   = [env.LOCALAPPDATA, 'omega-runner'].join(sep);

    assert.strictEqual(runner.LEGACY_RUNNER_PREFIX, 'em-runner-');

    // Every call answers the `.runner` proof itself, so the real C:\actions-runners is never read.
    const proven  = { isEmHome: () => true };
    const unknown = { isEmHome: () => false };

    // Both on disk: the em-runner home is ours by its name, C:\actions-runners only with
    // the proof. Without it, uninstall leaves that folder whole.
    assert.deepStrictEqual(runner.listLegacyRunnerHomes({ platform: 'win32', env, home, exists: () => true, ...proven }), [emHome, cHome]);
    assert.deepStrictEqual(runner.listLegacyRunnerHomes({ platform: 'win32', env, home, exists: () => true, ...unknown }), [emHome]);

    // Only what is actually on disk.
    const onDisk = new Set([cHome.toLowerCase()]);
    assert.deepStrictEqual(runner.listLegacyRunnerHomes({ platform: 'win32', env, home, exists: (p) => onDisk.has(p.toLowerCase()), ...proven }), [cHome]);
    assert.deepStrictEqual(runner.listLegacyRunnerHomes({ platform: 'win32', env, home, exists: () => false, ...proven }), []);

    // OMEGA_RUNNER_HOME pointed AT the legacy path: that is the install, not a leftover.
    assert.deepStrictEqual(runner.listLegacyRunnerHomes({ platform: 'win32', env, home: emHome.toUpperCase(), exists: () => true, ...proven }), [cHome]);

    // Nothing to find off Windows.
    assert.deepStrictEqual(runner.listLegacyRunnerHomes({ platform: 'darwin', env, home, exists: () => true, ...proven }), []);
  }));

  test('em-runner-* Startup shortcuts are listed apart from omega-runner-* ones', step(() => {
    // `start` launches omega shortcuts only; `status` names the legacy ones
    // and `uninstall` removes them. The two rosters never mix.
    const jetpack = require('fs-jetpack');
    const runner = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'runner.js'));

    const startupDir = mkTmp('omega-runner-startup-');
    jetpack.write(path.join(startupDir, 'omega-runner-host-acme.cmd'), '@echo off');
    jetpack.write(path.join(startupDir, 'omega-runner-host-zed.cmd'),  '@echo off');
    jetpack.write(path.join(startupDir, 'em-runner-host-acme.cmd'),    '@echo off');
    jetpack.write(path.join(startupDir, 'EM-RUNNER-host-old.CMD'),     '@echo off');
    jetpack.write(path.join(startupDir, 'em-runner-.cmd'),             '@echo off');   // prefix alone names no runner
    jetpack.write(path.join(startupDir, 'em-runner-notes.txt'),        'not a shortcut');
    jetpack.write(path.join(startupDir, 'Something Else.lnk'),         '');

    assert.deepStrictEqual(runner.listRunnerStartupShortcuts(startupDir), ['omega-runner-host-acme', 'omega-runner-host-zed']);
    assert.deepStrictEqual(runner.listLegacyRunnerStartupShortcuts(startupDir), ['EM-RUNNER-host-old', 'em-runner-host-acme']);

    assert.deepStrictEqual(runner.listRunnerStartupShortcuts(path.join(startupDir, 'missing')), []);
    assert.deepStrictEqual(runner.listLegacyRunnerStartupShortcuts(null), []);
  }));

  test('uninstall removes the runner home but keeps the box .env and its logs', step(async () => {
    // Configuration is not install state: a re-install never asks for the PIN or
    // the token again. Nor is the box's own trail: runner.log is what this very
    // uninstall is writing. With neither on disk the home goes whole.
    const jetpack = require('fs-jetpack');
    const runner = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'runner.js'));
    const runnerEnv = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'utils', 'runner-env.js'));

    const home = mkTmp('omega-runner-home-');
    jetpack.write(path.join(home, ENV_FILE), 'WIN_CSC_KEY_PASSWORD=keep-me');
    jetpack.write(runnerEnv.runnerLogFile(home), '# omega log\n');
    jetpack.write(path.join(home, 'config.json'), { registeredOrgs: ['foo'] });
    jetpack.write(path.join(home, 'actions-runner-foo', 'config.cmd'), 'rem foo');
    jetpack.write(path.join(home, '_template', 'config.cmd'), 'rem template');

    // The job guard's allow lists are configuration too: a list
    // narrowed by hand outlives an uninstall exactly as the `.env` does.
    // The hook SCRIPT is install state, and the next install writes it back.
    jetpack.write(path.join(home, 'allowed-repos.txt'), 'omegajs-dev/omega-omega\n');
    jetpack.write(path.join(home, 'allowed-actors.txt'), 'ianwieds\n');
    jetpack.write(path.join(home, 'job-started.js'), '// stale copy');

    await runner.removeRunnerHomeWithRetry(new Set(), home);

    assert.deepStrictEqual(jetpack.list(home).sort(), [ENV_FILE, 'allowed-actors.txt', 'allowed-repos.txt', 'logs']);
    assert.strictEqual(jetpack.read(path.join(home, ENV_FILE)), 'WIN_CSC_KEY_PASSWORD=keep-me');
    assert.strictEqual(jetpack.read(runnerEnv.runnerLogFile(home)), '# omega log\n');
    assert.strictEqual(jetpack.read(path.join(home, 'allowed-repos.txt')), 'omegajs-dev/omega-omega\n');

    jetpack.remove(path.join(home, 'allowed-repos.txt'));
    jetpack.remove(path.join(home, 'allowed-actors.txt'));

    // A kept org dir (its deregistration failed) survives beside them.
    jetpack.write(path.join(home, 'actions-runner-bar', 'config.cmd'), 'rem bar');
    jetpack.write(path.join(home, 'actions-runner-baz', 'config.cmd'), 'rem baz');
    await runner.removeRunnerHomeWithRetry(new Set([path.join(home, 'actions-runner-bar')]), home);
    assert.deepStrictEqual(jetpack.list(home).sort(), [ENV_FILE, 'actions-runner-bar', 'logs']);

    // Neither the .env nor the logs: the whole home goes.
    jetpack.remove(path.join(home, ENV_FILE));
    jetpack.remove(path.join(home, 'logs'));
    await runner.removeRunnerHomeWithRetry(new Set(), home);
    assert.strictEqual(jetpack.exists(home), false);

    // Logs alone are enough to keep the home standing.
    jetpack.write(runnerEnv.runnerLogFile(home), '# omega log\n');
    jetpack.write(path.join(home, 'config.json'), { registeredOrgs: ['foo'] });
    await runner.removeRunnerHomeWithRetry(new Set(), home);
    assert.deepStrictEqual(jetpack.list(home), ['logs']);
    jetpack.remove(home);

    // And a home that is not there is not an error.
    await runner.removeRunnerHomeWithRetry(new Set(), home);
  }));

  test('every runner subcommand tees its output to <runner home>/logs/runner.log, appending', step(async () => {
    // The box keeps its own record of what the runner commands did, beside
    // the install. It APPENDS: a `runner start` parent holds the file while
    // every `sign-windows` its listener spawns writes to the same one, and a
    // truncating open would throw the parent's trail away.
    const jetpack = require('fs-jetpack');
    const runner = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'runner.js'));
    const runnerEnv = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'utils', 'runner-env.js'));

    const home = mkTmp('omega-runner-home-');
    const logFile = runnerEnv.runnerLogFile(home);
    assert.strictEqual(logFile, path.join(home, 'logs', 'runner.log'));

    jetpack.write(path.join(home, ENV_FILE), [
      'GH_TOKEN="ghp_from_the_box"',
      'OMEGA_RUNNER_ORGS="acme"',
      `WIN_EV_TOKEN_PATH="${'a'.repeat(40)}"`,
      'WIN_CSC_KEY_PASSWORD="1234"',
      'SIGNTOOL_PATH="C:/sdk/signtool.exe"',
    ].join('\n'));

    // Two runs of a real subcommand, on a runner (CI is exactly when the
    // box's record is wanted: the log lives in the runner home, never in
    // a workspace).
    const walk = () => runner({
      _: ['runner', 'config'],
      _home: home, env: boxEnv({ GITHUB_ACTIONS: 'true' }), _interactive: true,
      _prompt: {
        input:    async ({ default: current }) => current || '',
        password: async () => '',
        checkbox: async () => ['acme'],
      },
      _discoverOrgs: async () => ['acme'],
    });
    await walk();
    await walk();

    const written = jetpack.read(logFile);
    assert.ok(written.includes("This box's signing configuration"), `expected ${JSON.stringify(written)} to include ${JSON.stringify("This box's signing configuration")}`);
    assert.ok(written.includes('Saved to'), `expected ${JSON.stringify(written)} to include ${JSON.stringify('Saved to')}`);
    assert.strictEqual((written.match(/# omega log/g) || []).length, 2);   // both runs kept
  }));

  test('off Windows a subcommand refuses BEFORE it writes: no runner home left in the cwd', step(async (t) => {
    // The platform gate runs before the log attaches, so a refused
    // `npx omega runner status` on a Mac writes nothing at all to the cwd.
    if (process.platform === 'win32') return t.skip('the platform gate passes on the box: there is no refusal to prove');

    const jetpack = require('fs-jetpack');
    const runner = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'runner.js'));
    const runnerEnv = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'utils', 'runner-env.js'));

    const home = mkTmp('omega-runner-home-');
    for (const sub of ['status', 'install', 'config', 'start']) {
      let threw;
      try {
        await runner({ _: ['runner', sub], _home: home, env: ownEnv(['OMEGA_RUNNER_FORCE']), _interactive: false });
      } catch (e) { threw = e; }
      assert.notStrictEqual(threw, undefined);
      assert.match(threw.message, /only runs on Windows/);
    }
    assert.strictEqual(jetpack.exists(runnerEnv.runnerLogFile(home)), false);
    assert.strictEqual(jetpack.exists(path.join(home, 'logs')), false);

    // An unknown subcommand still says so: the platform gate never speaks
    // for a name no subcommand answers to.
    let threw;
    try {
      await runner({ _: ['runner', 'banana'], _home: home, env: ownEnv(['OMEGA_RUNNER_FORCE']) });
    } catch (e) { threw = e; }
    assert.match(threw.message, /Unknown runner subcommand/);
    assert.strictEqual(jetpack.exists(path.join(home, 'logs')), false);
  }));

  test('there is no `self-update`: the dispatcher calls it an unknown subcommand', step(async () => {
    // Every runner verb runs as `npx omega runner <verb>` from the box's
    // clone, so there is no global package for it to update. The
    // home is one the test guard refuses, so no build of this command,
    // however old, can run a global npm install from this case.
    const os = require('os');
    const jetpack = require('fs-jetpack');
    const runner = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'runner.js'));

    const realish = path.join(os.homedir(), 'omega-runner-NOT-A-SCRATCH');
    let threw;
    try {
      await runner({ _: ['runner', 'self-update'], _home: realish });
    } catch (e) { threw = e; }
    assert.notStrictEqual(threw, undefined);
    assert.strictEqual(threw.message, 'Unknown runner subcommand: self-update');
    assert.strictEqual(jetpack.exists(realish), false);
  }));
});
