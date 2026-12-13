// Build-layer tests for cli.js alias resolution. We instantiate Main and call
// process({ _: ['<alias>'] }): the resolver looks up the alias map and require()s
// the command module. To avoid actually running the command, we stub each command
// to a no-op with stubModule before calling process().

const path = require('path');
const assert = require('node:assert/strict');
const { describe, test, steps, captureConsole, stubModule } = require('@omega.js/extension/test');

const DIST = path.join(__dirname, '..', '..', '..', 'dist');
const CLI_PATH = path.join(DIST, 'cli.js');
const COMMANDS_DIR = path.join(DIST, 'commands');

/** Seat `fn` as the command module `name`, answering the undo. */
function stubCommand(name, fn) {
  return stubModule(path.join(COMMANDS_DIR, `${name}.js`), fn);
}

function freshCli() {
  delete require.cache[CLI_PATH];
  return require(CLI_PATH);
}

describe('cli: alias resolution + dispatch', () => {
  const step = steps();

  test('positional "test" routes to commands/test.js', step(async () => {
    let invoked = false;
    const undo = stubCommand('test', async () => { invoked = true; });
    try {
      const Main = freshCli();
      await new Main().process({ _: ['test'] });
      assert.strictEqual(invoked, true);
    } finally {
      undo();
    }
  }));

  test('alias "-t" routes to test command', step(async () => {
    let invoked = false;
    const undo = stubCommand('test', async () => { invoked = true; });
    try {
      const Main = freshCli();
      await new Main().process({ _: [], t: true });
      assert.strictEqual(invoked, true);
    } finally {
      undo();
    }
  }));

  test('positional "clean" routes to commands/clean.js', step(async () => {
    let invoked = false;
    const undo = stubCommand('clean', async () => { invoked = true; });
    try {
      const Main = freshCli();
      await new Main().process({ _: ['clean'] });
      assert.strictEqual(invoked, true);
    } finally {
      undo();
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

  test('command options are forwarded', step(async () => {
    let received = null;
    const undo = stubCommand('test', async (opts) => { received = opts; });
    try {
      const Main = freshCli();
      await new Main().process({ _: ['test'], layer: 'build', filter: 'foo' });
      assert.strictEqual(received.layer, 'build');
      assert.strictEqual(received.filter, 'foo');
    } finally {
      undo();
    }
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

  test('mirrored aliases: -t routes to test, -d routes to deploy', step(() => {
    const { aliases } = freshCli().config;
    assert.strictEqual(aliases.test.includes('-t'), true);
    assert.strictEqual(aliases.deploy.includes('-d'), true);
  }));
});
