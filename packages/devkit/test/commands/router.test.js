// Unit tests for src/cli-router.js — the shared framework CLI dispatcher.
//
// Fixture command modules live in test/fixtures/cli-commands/; each records its
// run by mutating the options object the test passes in (no globals), matching
// the real command contract: module.exports = async (options) => {}.

const assert = require('node:assert/strict');
const { describe, test, captureConsole, ownEnv } = require('@omega.js/devkit/test');
const path = require('path');
const { createCliRouter } = require('../../src/cli-router');

const COMMANDS_DIR = path.join(__dirname, '..', 'fixtures', 'cli-commands');

const ALIASES = {
  install: ['-i', 'i', '--install'],
  setup: ['-s', '--setup'],
  version: ['-v', '--version'],
};

function makeMain(overrides) {
  const Main = createCliRouter({
    commandsDir: COMMANDS_DIR,
    aliases: ALIASES,
    ...overrides,
  });
  return new Main();
}

// One process() run's own console output and returned exit code, captured for the case <t>.
async function captured(t, fn) {
  const out = captureConsole(t, ['log']);
  const err = captureConsole(t, ['error']);
  const exitCode = await fn();
  return { out: out.join('\n'), err: err.join('\n'), exitCode };
}

describe('cli-router', () => {
  test('exports createCliRouter as a function', () => {
    assert.strictEqual(typeof createCliRouter, 'function');
  });

  test('throws without commandsDir', () => {
    assert.throws(() => createCliRouter({}), { message: /commandsDir is required/ });
  });

  test('exposes the resolved dispatch table as Main.config', () => {
    const Main = createCliRouter({ commandsDir: COMMANDS_DIR, aliases: ALIASES });
    assert.strictEqual(Main.config.commandsDir, COMMANDS_DIR);
    assert.deepStrictEqual(Main.config.aliases, ALIASES);
    assert.strictEqual(Main.config.defaultCommand, 'help', 'the OMEGA default is help — setup is retired');
  });

  test('positional command name runs the matching module and returns exit code 0', async () => {
    const options = { _: ['version'] };
    assert.strictEqual(await makeMain().process(options), 0);
    assert.strictEqual(options.__ran, 'version');
  });

  test('a command that returns a number makes it the exit code', async () => {
    assert.strictEqual(await makeMain().process({ _: ['code'], code: 3 }), 3);
  });

  test('positional alias resolves to its command', async () => {
    const options = { _: ['i'] };
    await makeMain().process(options);
    assert.strictEqual(options.__ran, 'install');
  });

  test('flag-style alias resolves to its command', async () => {
    const options = { _: [], v: true };
    await makeMain().process(options);
    assert.strictEqual(options.__ran, 'version');
  });

  test('no positional or flag falls back to the default command (help)', async (t) => {
    // The OMEGA default is help: a bare `omega` prints the listing instead of
    // silently running a command.
    const options = { _: [] };
    const { out } = await captured(t, () => makeMain().process(options));
    assert.strictEqual(options.__ran, undefined, 'a bare invocation runs no command');
    assert.match(out, /Usage: omega <command>/);
  });

  test('defaultCommand override is honored', async () => {
    const options = { _: [] };
    await makeMain({ defaultCommand: 'version' }).process(options);
    assert.strictEqual(options.__ran, 'version');
  });

  test('unknown positional prints the available-command listing and returns exit code 1 (no throw)', async (t) => {
    const before = process.exitCode;
    const { err, exitCode } = await captured(t, () => makeMain().process({ _: ['nope'] }));
    assert.match(err, /Unknown command "nope"/);
    assert.match(err, /Available: boom, code, install, refuse, setup, version/);
    assert.strictEqual(exitCode, 1);
    assert.strictEqual(process.exitCode, before, 'the router returns the code and leaves the process exit code to the bin');
  });

  test('a fallback handler runs a command that has no file, and a null one leaves the unknown answer', async (t) => {
    const asked = [];
    const main = makeMain({
      fallback: (command) => {
        asked.push(command);
        return command === 'passed' ? async (options) => { options.__ran = 'fallback'; } : null;
      },
    });

    const options = { _: ['passed'] };
    await main.process(options);
    assert.strictEqual(options.__ran, 'fallback');

    const { err, exitCode } = await captured(t, () => main.process({ _: ['nope'] }));
    assert.match(err, /Unknown command "nope"/);
    assert.strictEqual(exitCode, 1);

    await main.process({ _: ['version'] });
    assert.deepStrictEqual(asked, ['passed', 'nope'], 'a command with a file never asks the fallback');
  });

  test('command errors surface once (own stack, exit code 1) with no wrapper prefix or rethrow', async (t) => {
    const { err, exitCode } = await captured(t, () => makeMain().process({ _: ['boom'] }));
    assert.match(err, /kaboom/);
    // A BUG prints its stack, where a refusal prints its message alone. The refusal
    // twin below asserts the absence, so this one asserts the presence: together
    // they pin the branch, which a message-only print would otherwise satisfy.
    assert.match(err, /\n\s+at /, 'a genuine error keeps its stack frames');
    assert.doesNotMatch(err, /Error executing command/);
    assert.strictEqual(exitCode, 1);
  });

  test('a crafted refusal prints its message alone: no stack under it', async (t) => {
    // A refused command renders the SAME way on every surface: the crafted lines,
    // nothing added. The stack belongs to a bug, and a refusal is not one.
    const { err, exitCode } = await captured(t, () => makeMain().process({ _: ['refuse'] }));
    assert.match(err, /refusing to scaffold into/);
    assert.doesNotMatch(err, /at Object/, 'a refusal never prints a stack frame');
    assert.doesNotMatch(err, /^Error: /m, 'nor the Error: prefix a stack carries');
    assert.strictEqual(exitCode, 1);
  });

  test('--help routes to the built-in help, never the default command', async (t) => {
    const options = { _: [], help: true };
    const { out } = await captured(t, () => makeMain().process(options));
    assert.strictEqual(options.__ran, undefined);
    assert.match(out, /Usage: omega <command>/);
    assert.match(out, /install \(-i, i, --install\)/);
    assert.match(out, /setup \(-s, --setup\)/);
  });

  test('--help beats a positional command: `omega deploy --help` must never RUN deploy', async (t) => {
    const options = { _: ['install'], help: true };
    const { out } = await captured(t, () => makeMain().process(options));
    assert.strictEqual(options.__ran, undefined);
    assert.match(out, /Usage: omega <command>/);
  });

  test('a command typed with --yes runs with OMEGA_YES=1 in its environment, and one without it does not', async () => {
    const approved = { _: ['version'], yes: true, env: ownEnv(['OMEGA_YES']) };
    assert.strictEqual(await makeMain().process(approved), 0);
    assert.strictEqual(approved.env.OMEGA_YES, '1');

    const plain = { _: ['version'], env: ownEnv(['OMEGA_YES']) };
    assert.strictEqual(await makeMain().process(plain), 0);
    assert.strictEqual('OMEGA_YES' in plain.env, false);
  });

  test('--no-yes takes an OMEGA_YES=1 of the shell off the run, and a command with neither keeps it', async () => {
    const off = { _: ['version'], yes: false, env: ownEnv({ OMEGA_YES: '1' }) };
    assert.strictEqual(await makeMain().process(off), 0);
    assert.strictEqual('OMEGA_YES' in off.env, false);

    const plain = { _: ['version'], env: ownEnv({ OMEGA_YES: '1' }) };
    assert.strictEqual(await makeMain().process(plain), 0);
    assert.strictEqual(plain.env.OMEGA_YES, '1');
  });

  test('positional "help" and -h reach the same built-in help, each run printing its own copy and returning 0', async (t) => {
    const positional = await captured(t, () => makeMain().process({ _: ['help'] }));
    const shortFlag = await captured(t, () => makeMain().process({ _: [], h: true }));
    for (const run of [positional, shortFlag]) {
      assert.strictEqual(run.out.match(/Usage: omega <command>/g).length, 1, run.out);
      assert.strictEqual(run.exitCode, 0);
    }
  });
});
