// Build-layer tests for cli.js alias resolution and dispatch: the cheap verbs run for
// real, the CLI file as a child in a scratch target. `build` is a minutes-long gulp
// build (build.test.js keeps its stand-in), and `update` asks the npm registry.

const path = require('path');
const fs = require('fs');
const assert = require('node:assert/strict');
const { describe, test, steps, run, verbEnv, captureConsole } = require('@omega.js/extension/test');
const { extensionTarget, CLI_RUN } = require('../../lib/_extension-target.js');

const DIST = path.join(__dirname, '..', '..', '..', 'dist');
const CLI_PATH = path.join(DIST, 'cli.js');
const COMMANDS_DIR = path.join(DIST, 'commands');

/** Run `omega <args>` in the target `dir` to its end. */
function omega(dir, args) {
  return run(process.execPath, [CLI_RUN, ...args], { cwd: dir, env: verbEnv({ NO_COLOR: '1' }) });
}

function freshCli() {
  delete require.cache[CLI_PATH];
  return require(CLI_PATH);
}

describe('cli: alias resolution + dispatch', () => {
  const step = steps();

  // The refusal is the test verb's own, and it names the option the command line carried.
  test('positional "test" and its alias "-t" reach the test verb, options forwarded', step(() => {
    const dir = extensionTarget({});
    for (const verb of ['test', '-t']) {
      const { status, output } = omega(dir, [verb, '--pool=2']);
      assert.strictEqual(status, 1, output);
      assert.ok(output.includes('[@omega.js/extension:test] omega test refuses --pool=2'), output);
    }
  }));

  test('positional "clean" and its alias "-c" empty the build folders, and nothing else', step(() => {
    for (const verb of ['clean', '-c']) {
      const built = ['.temp/a.txt', 'dist/a.txt', 'packaged/a.txt'];
      const dir = extensionTarget(Object.fromEntries([...built, 'src/a.txt'].map((file) => [file, 'x'])));
      const { status, output } = omega(dir, [verb]);

      assert.strictEqual(status, 0, output);
      assert.deepStrictEqual(built.filter((file) => fs.existsSync(path.join(dir, file))), []);
      assert.strictEqual(fs.existsSync(path.join(dir, 'src/a.txt')), true);
    }
  }));

  test('no command prints help and runs nothing, and lists no setup', step(async (t) => {
    const Main = freshCli();
    const lines = captureConsole(t, ['log']);
    await new Main().process({ _: [] });

    assert.ok(lines.join('\n').includes('Usage: omega <command>'));
    assert.strictEqual(lines.join('\n').includes('  setup'), false);
  }));

  test('unknown command prints the available listing + exit code 1 (no throw)', step(async (t) => {
    const Main = freshCli();
    const errors = captureConsole(t, ['error']);
    const code = await new Main().process({ _: ['totally-not-a-command-xyz'] });
    assert.ok(errors.join('\n').includes('Unknown command "totally-not-a-command-xyz"'));
    assert.ok(errors.join('\n').includes('Available:'));
    assert.strictEqual(code, 1);
  }));

  test('cli-run declares its value-less flags and claims neither --help nor --version (router owns both)', step(() => {
    // The parse the bin really performs: --help and --version reach the alias
    // table and the router's generated help, never a built-in stub.
    const { BOOLEAN_FLAGS } = require(path.join(DIST, 'cli-run.js'));
    const { parseArgv } = require('../../../dist/vendor/devkit/argv.js');
    const parse = (args) => parseArgv(args, { booleans: BOOLEAN_FLAGS });

    // A value-less flag never swallows the next positional.
    const extended = parse(['test', '--extended', 'test/build/commands/dispatch.test.js']);
    assert.strictEqual(extended.extended, true);
    assert.strictEqual(extended._.join(' '), 'test test/build/commands/dispatch.test.js');

    // A value flag keeps its value in the space-separated form too.
    assert.strictEqual(parse(['test', '--filter', 'auth']).filter, 'auth');

    // Every value-LESS flag is declared, so none of them can eat the token
    // after it: `omega update --dry-run extra` keeps the positional.
    const planned = parse(['update', '--dry-run', 'extra']);
    assert.strictEqual(planned.dryRun, true);
    assert.strictEqual(planned._.join(' '), 'update extra');

    // And --help reaches the router rather than a built-in.
    assert.strictEqual(parse(['deploy', '--help']).help, true);
  }));

  test('update: --dry-run reaches devkit runUpdate as dryRun, and a bare run installs', step(async () => {
    const devkitUpdate = require('../../../dist/vendor/devkit/update.js');
    const { BOOLEAN_FLAGS } = require(path.join(DIST, 'cli-run.js'));
    const { parseArgv } = require('../../../dist/vendor/devkit/argv.js');
    const commandFile = path.join(COMMANDS_DIR, 'update.js');

    // The command destructures runUpdate at load, so the stub lands before a fresh require
    async function run(args) {
      const original = devkitUpdate.runUpdate;
      const seen = [];
      devkitUpdate.runUpdate = async (options) => { seen.push(options); };
      delete require.cache[commandFile];
      try {
        await require(commandFile)(parseArgv(args, { booleans: BOOLEAN_FLAGS }));
      } finally {
        devkitUpdate.runUpdate = original;
        delete require.cache[commandFile];
      }
      assert.strictEqual(seen.length, 1);
      return seen[0];
    }

    assert.strictEqual((await run(['update', '--dry-run'])).dryRun, true);
    assert.strictEqual(Boolean((await run(['update'])).dryRun), false);
  }));

  test("the .env overlay the CLI loads is its verb's, whichever terminal it is typed in", step(() => {
    const dir = extensionTarget(Object.fromEntries(['', '.development', '.testing', '.production'].map((overlay) => [`.env${overlay}`, `BRAND_PROBE="${overlay}"\n`])));
    const boot = `require(${JSON.stringify(CLI_PATH)}); process.stdout.write(process.env.BRAND_PROBE);`;
    const probe = (verb, env) => run(process.execPath, ['-e', boot, 'omega', verb], { cwd: dir, env: verbEnv(env) }).output;

    assert.strictEqual(probe('build', { TERM_PROGRAM: 'vscode' }), '.production');
    assert.strictEqual(probe('dev', { TERM_PROGRAM: 'iTerm.app' }), '.development');
    assert.strictEqual(probe('build', { TERM_PROGRAM: 'vscode', OMEGA_ENVIRONMENT: 'testing' }), '.testing');
  }));

  test("the config overlay a verb composes is its verb's too, so a laptop never ships the development one", step(() => {
    const dir = extensionTarget({
      'config/omega.json5': "{ brand: { id: 'acme', name: 'base' }, targets: { extension: { type: 'extension' } } }",
      ...Object.fromEntries(['development', 'testing', 'production'].map((overlay) => [`config/omega.${overlay}.json5`, `{ brand: { name: '${overlay}' } }`])),
    });
    const boot = `require(${JSON.stringify(CLI_PATH)}); process.stdout.write(require(${JSON.stringify(path.join(DIST, 'build.js'))}).getConfig().brand.name);`;
    const probe = (verb, env = {}) => run(process.execPath, ['-e', boot, 'omega', verb], { cwd: dir, env: verbEnv({ TERM_PROGRAM: 'vscode', OMEGA_HOME: path.join(dir, 'home'), ...env }) }).output;

    assert.deepStrictEqual(Object.fromEntries(['deploy', 'build', 'dev', 'test', 'clean'].map((verb) => [verb, probe(verb)])), {
      deploy: 'production', build: 'production', dev: 'development', test: 'testing', clean: 'development',
    });
    assert.strictEqual(probe('deploy', { OMEGA_ENVIRONMENT: 'testing' }), 'testing');
  }));

  test('mirrored aliases: -t routes to test, -d routes to deploy', step(() => {
    const { aliases } = freshCli().config;
    assert.strictEqual(aliases.test.includes('-t'), true);
    assert.strictEqual(aliases.deploy.includes('-d'), true);
  }));
});
