/**
 * Brand-root `omega build` / `omega clean` fan-outs: every target, framework and
 * custom alike, runs its own `npm run <verb>` in its dir, in DEPENDENCY order
 * (backend first, custom targets last). A target that declares no such script
 * steps aside LOUDLY and is never counted a failure, and a failing target does not
 * stop the rest: the run exits 1.
 *
 * Nothing here spawns anything: both commands take their runner as a seam
 * (custom-target.test.js's pattern), over a real fixture brand on disk.
 */
const { describe, test, mkTmp, ownEnv, captureConsole } = require('@omega.js/devkit/test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const jetpack = require('fs-jetpack');

// A call that missed its `env` reaches no real `claude` or `gh`, and no real ~/.omega
require('../lib/machine-floor.js');

const buildCommand = require('../../src/commands/build.js');
const cleanCommand = require('../../src/commands/clean.js');

/**
 * A brand monorepo on disk: a web target, a backend target, an extension
 * target, and a custom `api` target whose package.json carries `scripts`. The
 * dirs are written web-first so any ordering assertion proves the ORDER
 * came from the fan-out, not the directory listing.
 */
function stageBrand({ scripts = { build: 'tsc', clean: 'rm -rf dist' }, extension = false } = {}) {
  const root = mkTmp('mgr-build-cmd-');

  jetpack.write(path.join(root, 'package.json'), JSON.stringify({ name: 'fixture-brand', private: true, workspaces: ['targets/*'] }));
  jetpack.write(path.join(root, 'config', 'omega.json5'), `{
  brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://fixture-brand.test' },
  targets: { web: { type: 'web' }, backend: { type: 'backend' }${extension ? ", extension: { type: 'extension' }" : ''}, api: { type: 'custom' } },
}
`);

  const verbScripts = { build: 'omega build', clean: 'omega clean' };
  jetpack.write(path.join(root, 'targets', 'web', 'package.json'), JSON.stringify({ name: 'web', private: true, devDependencies: { '@omega.js/web': '*' }, scripts: verbScripts }));
  jetpack.write(path.join(root, 'targets', 'backend', 'package.json'), JSON.stringify({ name: 'backend', private: true, dependencies: { '@omega.js/backend': '*' }, scripts: verbScripts }));
  jetpack.write(path.join(root, 'targets', 'api', 'package.json'), JSON.stringify({ name: 'api', private: true, scripts }));
  if (extension) {
    jetpack.write(path.join(root, 'targets', 'extension', 'package.json'), JSON.stringify({
      name: 'extension', private: true, dependencies: { '@omega.js/extension': '*' }, scripts: { build: 'gulp build' },
    }));
  }

  return root;
}

/**
 * Run a fan-out command from the brand root with its runner stubbed, capturing
 * the case <t>'s console output and the exit code the command returns.
 */
async function runFanout(t, command, root, options = {}, { fail = [] } = {}) {
  const calls = [];
  const cwd0 = process.cwd();
  const restoreTee = require('@omega.js/devkit/attach-log-file').mark();

  const lines = captureConsole(t, ['log', 'error']);
  process.chdir(root);

  try {
    const code = await command(options, {
      run: async (cmd, args, cwd, extraEnv, { env }) => {
        calls.push({ command: cmd, args, cwd, name: path.basename(cwd), probe: env.BUILD_FOLD_PROBE });
        return fail.includes(path.basename(cwd)) ? { success: false, error: 'exit code 1' } : { success: true };
      },
    });
    return { calls, output: lines.join('\n'), code };
  } finally {
    // The fan-out tees to <brandRoot>/logs/<verb>.log: release the writers, or
    // the tee keeps this process' stdout pointed at the fixture's log.
    restoreTee();
    process.chdir(cwd0);
  }
}

describe('build-clean-command', () => {
  // ─── the build fan-out ───────────────────────────────────────────────────────
  test('omega build: every target type builds, in dependency order, custom LAST', async (t) => {
    const { calls, code } = await runFanout(t, buildCommand, stageBrand());

    assert.deepStrictEqual(calls.map((call) => call.name), ['backend', 'web', 'api']);
    assert.strictEqual(code, undefined, 'all targets green → no error exit code');

    // Every target runs its own script, framework and custom alike
    for (const call of calls) {
      assert.strictEqual(call.command, 'npm');
      assert.deepStrictEqual(call.args, ['run', 'build']);
    }
  });

  test("omega build: a custom target builds with the brand's keys, and a framework target folds its own", async (t) => {
    const root = stageBrand();
    jetpack.write(path.join(root, '.env'), 'BUILD_FOLD_PROBE="brand-made-up"\n');

    const { calls } = await runFanout(t, buildCommand, root, { env: ownEnv({ BUILD_FOLD_PROBE: undefined }) });

    assert.deepStrictEqual(calls.map((call) => [call.name, call.probe]), [['backend', undefined], ['web', undefined], ['api', 'brand-made-up']]);
  });

  test('omega build: a custom target with no build script is a LOUD skip, never a failure', async (t) => {
    const { calls, output, code } = await runFanout(t, buildCommand, stageBrand({ scripts: { clean: 'rm -rf dist' } }));

    assert.deepStrictEqual(calls.map((call) => call.name), ['backend', 'web'], 'the api target ran nothing');
    assert.match(output, /api/, 'the skip names the target');
    assert.match(output, /"build" script/, 'and the verb it had no script for');
    assert.strictEqual(code, undefined, 'an absent script is not an error');
  });

  test('omega build: a framework target runs the build script it declares, never a bin behind it', async (t) => {
    const { calls } = await runFanout(t, buildCommand, stageBrand({ extension: true }));

    // The fixture extension declares `gulp build`: the target's script is the verb's one lane
    const extension = calls.find((call) => call.name === 'extension');
    assert.strictEqual(extension.command, 'npm');
    assert.deepStrictEqual(extension.args, ['run', 'build']);
  });

  test('omega build: a failing target never stops the rest — every one is reported, exit 1', async (t) => {
    const { calls, code } = await runFanout(t, buildCommand, stageBrand(), {}, { fail: ['backend'] });

    assert.deepStrictEqual(calls.map((call) => call.name), ['backend', 'web', 'api'], 'the fan-out kept going');
    assert.strictEqual(code, 1);
  });

  test('omega build: --target= narrows to one target, by its NAME', async (t) => {
    const { calls } = await runFanout(t, buildCommand, stageBrand(), { target: 'api' });

    assert.deepStrictEqual(calls.map((call) => call.name), ['api']);

    const byName = await runFanout(t, buildCommand, stageBrand(), { target: 'web' });
    assert.deepStrictEqual(byName.calls.map((call) => call.name), ['web'], 'the name IS the dir');
  });

  test('omega build: a --target= token matching nothing STOPS the run, never a matched subset', async (t) => {
    await assert.rejects((() => runFanout(t, buildCommand, stageBrand(), { target: 'hosting' }))(), (error) => {
        assert.strictEqual(error.refusal, true);
        assert.match(error.message, /Unknown --target token "hosting"/);
        assert.match(error.message, /this brand's targets are api, backend, web/, 'the error names what the brand actually has');
        return true;
      });

    // A typo beside a real target never builds the matched half
    await assert.rejects((() => runFanout(t, buildCommand, stageBrand(), { target: 'web,hosting' }))(), { message: /Unknown --target token "hosting"/ });
  });

  // --target= is the one picker. Both verbs share the one fan-out, so one
  // refusal of another serves both: never ignored, never aliased
  test('omega build/clean: --only and --except are REFUSED, naming --target=', async (t) => {
    for (const command of [buildCommand, cleanCommand]) {
      await assert.rejects((() => runFanout(t, command, stageBrand(), { only: 'api' }))(), (error) => {
          assert.strictEqual(error.refusal, true, 'a refusal prints its message alone (no stack)');
          assert.match(error.message, /--only is retired: pick targets with --target=/);
          return true;
        });
      await assert.rejects((() => runFanout(t, command, stageBrand(), { except: 'api' }))(), { message: /--except is retired/ });
    }
  });

  test('omega build --dry-run: nothing runs at all, every target prints its plan', async (t) => {
    const { calls, output, code } = await runFanout(t, buildCommand, stageBrand(), { 'dry-run': true, dryRun: true });

    assert.deepStrictEqual(calls, [], 'a dry run executes NOTHING');
    assert.match(output, /would run npm run build in targets\/backend/, 'every target reports its plan');
    assert.match(output, /would run npm run build in targets\/web/);
    assert.match(output, /would run npm run build in targets\/api/);
    assert.strictEqual(code, undefined, 'a dry run is not a failure');
  });

  // ─── the clean fan-out ───────────────────────────────────────────────────────
  test('omega clean: every target type cleans, in the same order', async (t) => {
    const { calls, code } = await runFanout(t, cleanCommand, stageBrand());

    assert.deepStrictEqual(calls.map((call) => call.name), ['backend', 'web', 'api']);
    assert.deepStrictEqual(calls[0].args, ['run', 'clean'], 'a framework target runs its own script');
    assert.deepStrictEqual(calls[2].args, ['run', 'clean'], 'and so does a custom target');
    assert.strictEqual(code, undefined);
  });

  test('omega clean: a custom target with no clean script is the same loud skip', async (t) => {
    const { calls, output, code } = await runFanout(t, cleanCommand, stageBrand({ scripts: { build: 'tsc' } }));

    assert.deepStrictEqual(calls.map((call) => call.name), ['backend', 'web']);
    assert.match(output, /api/);
    assert.match(output, /"clean" script/);
    assert.strictEqual(code, undefined);
  });

  // ─── reachability + the no-brand guard ───────────────────────────────────────
  test('cli routes `build` and `clean` through ALIASES to their command files', () => {
    const Main = require('../../src/cli.js');

    for (const verb of ['build', 'clean']) {
      assert.ok(Object.prototype.hasOwnProperty.call(Main.config.aliases, verb), `${verb} is aliased like dev/test/deploy`);
      assert.ok(fs.existsSync(path.join(Main.config.commandsDir, `${verb}.js`)), `${verb}.js dispatches`);
    }
  });

  test('outside any brand: both verbs error with exit 1 and run nothing', async (t) => {
    for (const command of [buildCommand, cleanCommand]) {
      const scratch = mkTmp('mgr-build-cmd-nobrand-');
      const { calls, code } = await runFanout(t, command, scratch);

      assert.deepStrictEqual(calls, []);
      assert.strictEqual(code, 1);
    }
  });
});
