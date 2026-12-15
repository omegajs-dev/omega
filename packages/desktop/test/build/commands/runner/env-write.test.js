// env-write tests: the box .env writer rewrites a key in place, one line
// per key, and every case runs against its own temp home, never the box's.

// The scratch redirect loads first: it marks this process a test run, which is
// what arms the real-home refusals the refusal cases pin.
const { SCRATCH_HOME, FILLED } = require('../../../../dist/test/utils/runner-scratch.js');
const path = require('path');
const fs = require('fs');
const os = require('os');
const jetpack = require('fs-jetpack');
const runnerEnv = require('../../../../dist/utils/runner-env.js');
const assert = require('node:assert/strict');
const { describe, test, mkTmp, ownEnv } = require('@omega.js/desktop/test');
const { ENV_FILE } = require('../../../../dist/vendor/devkit/env-file.js');

describe('runner-env writeRunnerEnvValues', () => {
  test('a write replaces every line assigning the key, a placeholder above a set line included', () => {
    // dotenv reads a key's LAST line, so a later line left behind would
    // win over the new value and the read-back would refuse the write.
    const home = mkTmp('omega-runner-home-');
    jetpack.write(path.join(home, ENV_FILE), '# GH_TOKEN=""\nGH_TOKEN="old"\nSIGNTOOL_PATH="s"\n');
    runnerEnv.writeRunnerEnvValues(home, { GH_TOKEN: 'new' }, 'runner config');

    const written = jetpack.read(path.join(home, ENV_FILE));
    assert.strictEqual((written.match(/^\s*#?\s*GH_TOKEN\s*=/gm) || []).length, 1);
    assert.ok(written.includes('SIGNTOOL_PATH="s"'), `expected ${JSON.stringify(written)} to include ${JSON.stringify('SIGNTOOL_PATH="s"')}`);
    const back = {};
    runnerEnv.loadRunnerEnv({ home, env: back });
    assert.strictEqual(back.GH_TOKEN, 'new');
  });

  test('a write replaces a later export or indented assignment of the key', () => {
    for (const later of ['export GH_TOKEN="b"', '  GH_TOKEN="b"']) {
      const home = mkTmp('omega-runner-home-');
      jetpack.write(path.join(home, ENV_FILE), `GH_TOKEN="a"\n${later}\n`);
      runnerEnv.writeRunnerEnvValues(home, { GH_TOKEN: 'new' }, 'runner config');

      const written = jetpack.read(path.join(home, ENV_FILE));
      assert.strictEqual((written.match(/^\s*(?:export\s+)?GH_TOKEN\s*=/gm) || []).length, 1);
      const back = {};
      runnerEnv.loadRunnerEnv({ home, env: back });
      assert.strictEqual(back.GH_TOKEN, 'new');
    }
  });

  test('a write replaces a multi-line quoted value whole', () => {
    const home = mkTmp('omega-runner-home-');
    jetpack.write(path.join(home, ENV_FILE), 'GH_TOKEN="first\nsecond"\nSIGNTOOL_PATH="s"\n');
    runnerEnv.writeRunnerEnvValues(home, { GH_TOKEN: 'new' }, 'runner config');

    const written = jetpack.read(path.join(home, ENV_FILE));
    assert.strictEqual(written, 'GH_TOKEN="new"\nSIGNTOOL_PATH="s"\n');
  });

  test('a test run refuses to lay down a .env in a runner home that is not a scratch', async () => {
    // A folder outside .temp and the OS temp dir stands in for the box's real
    // home. The env is filled so nothing is missing: the home is the only
    // reason left to refuse, and the folder must come out as it went in.
    const home = fs.mkdtempSync(path.join(os.homedir(), 'omega-runner-real-'));
    try {
      assert.strictEqual(runnerEnv.isScratchRunnerHome(home), false);

      let threw;
      try {
        await runnerEnv.ensureRunnerConfig({ home, env: { ...FILLED }, interactive: false, prompt: {}, command: 'runner start' });
      } catch (e) { threw = e; }
      assert.notStrictEqual(threw, undefined);
      assert.ok(threw.message.includes('Refusing `runner start`'), `expected ${JSON.stringify(threw.message)} to include ${JSON.stringify('Refusing `runner start`')}`);
      assert.ok(threw.message.includes('OMEGA_ENVIRONMENT=testing'), `expected ${JSON.stringify(threw.message)} to include ${JSON.stringify('OMEGA_ENVIRONMENT=testing')}`);
      assert.ok(threw.message.includes(home), `expected ${JSON.stringify(threw.message)} to include ${JSON.stringify(home)}`);
      assert.deepStrictEqual(jetpack.list(home), []);
    } finally {
      jetpack.remove(home);
    }
  });

  test('a test run refuses to change a .env already in a runner home that is not a scratch', () => {
    const home = fs.mkdtempSync(path.join(os.homedir(), 'omega-runner-real-'));
    const before = 'GH_TOKEN="from-the-box"\nSIGNTOOL_PATH="s"\n';
    try {
      jetpack.write(path.join(home, ENV_FILE), before);

      let threw;
      try {
        runnerEnv.writeRunnerEnvValues(home, { GH_TOKEN: 'from-a-test' }, 'runner config');
      } catch (e) { threw = e; }
      assert.notStrictEqual(threw, undefined);
      assert.ok(threw.message.includes('Refusing `runner config`'), `expected ${JSON.stringify(threw.message)} to include ${JSON.stringify('Refusing `runner config`')}`);
      assert.ok(threw.message.includes('OMEGA_ENVIRONMENT=testing'), `expected ${JSON.stringify(threw.message)} to include ${JSON.stringify('OMEGA_ENVIRONMENT=testing')}`);
      assert.ok(threw.message.includes(home), `expected ${JSON.stringify(threw.message)} to include ${JSON.stringify(home)}`);
      assert.strictEqual(jetpack.read(path.join(home, ENV_FILE)), before);
    } finally {
      jetpack.remove(home);
    }
  });

  test('a write that names no command throws before the file is touched, on a scratch home too', () => {
    const home = mkTmp('omega-runner-home-');
    const before = 'GH_TOKEN="old"\n';
    jetpack.write(path.join(home, ENV_FILE), before);
    for (const command of [undefined, '']) {
      let threw;
      try {
        runnerEnv.writeRunnerEnvValues(home, { GH_TOKEN: 'new' }, command);
      } catch (e) { threw = e; }
      assert.notStrictEqual(threw, undefined);
      assert.ok(threw.message.includes('needs the command that was run'), `expected ${JSON.stringify(threw.message)} to include ${JSON.stringify('needs the command that was run')}`);
    }
    assert.strictEqual(jetpack.read(path.join(home, ENV_FILE)), before);
  });

  test('a refusal reached through sign-windows names sign-windows, not a runner subcommand', async () => {
    // --verify-only keeps the run from signing even past the config step.
    const signWindows = require('../../../../dist/commands/sign-windows.js');
    const home = fs.mkdtempSync(path.join(os.homedir(), 'omega-runner-real-'));
    const target = path.join(mkTmp('omega-sign-in-'), 'App.exe');
    jetpack.write(target, 'MZ');
    try {
      let threw;
      try {
        await signWindows({ target, 'verify-only': true, env: ownEnv({ OMEGA_RUNNER_HOME: home }) });
      } catch (e) { threw = e; }
      assert.notStrictEqual(threw, undefined);
      assert.ok(threw.message.includes('Refusing `sign-windows`'), `expected ${JSON.stringify(threw.message)} to include ${JSON.stringify('Refusing `sign-windows`')}`);
      assert.ok(threw.message.includes(home), `expected ${JSON.stringify(threw.message)} to include ${JSON.stringify(home)}`);
      assert.ok(!threw.message.includes('runner config'), `expected ${JSON.stringify(threw.message)} not to include ${JSON.stringify('runner config')}`);
      assert.deepStrictEqual(jetpack.list(home), []);
    } finally {
      jetpack.remove(home);
    }
  });

  test('sign-windows handed an env that names no runner home uses the one this process resolved, never the box default', async () => {
    const signWindows = require('../../../../dist/commands/sign-windows.js');
    const scratch = mkTmp('omega-sign-no-home-');
    const target = path.join(scratch, 'App.exe');
    jetpack.write(target, 'MZ');
    // The box default under this env is a made-up folder no case creates.
    const env = {
      ...ownEnv(['OMEGA_RUNNER_HOME', ...Object.keys(FILLED)]),
      LOCALAPPDATA: path.join(os.homedir(), `omega-made-up-appdata-${process.pid}`),
      OMEGA_SIGN_LOG: path.join(scratch, 'omega-signing.log'),
      OMEGA_NON_INTERACTIVE: '1',
    };

    assert.strictEqual(signWindows.boxLogTarget({ env }), path.join(SCRATCH_HOME, 'logs', 'runner.log'));

    // The settings it misses are named in that home's own file.
    let threw;
    try {
      await signWindows({ target, 'verify-only': true, env });
    } catch (e) { threw = e; }
    assert.ok(threw?.message.includes(path.join(SCRATCH_HOME, ENV_FILE)), `expected ${JSON.stringify(threw?.message)} to name ${path.join(SCRATCH_HOME, ENV_FILE)}`);
    assert.strictEqual(fs.existsSync(env.LOCALAPPDATA), false);
  });
});
