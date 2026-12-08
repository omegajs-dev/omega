// Unit tests for src/cli-router.js — the shared framework CLI dispatcher.
//
// Fixture command modules live in test/fixtures/cli-commands/; each records its
// run by mutating the options object the test passes in (no globals), matching
// the real command contract: module.exports = async (options) => {}.

const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');
const path = require('path');
const { createCliRouter } = require('../src/cli-router');

const COMMANDS_DIR = path.join(__dirname, 'fixtures', 'cli-commands');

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

// Capture console output + exit code around a process() call, restoring after.
async function captured(fn) {
  const out = [];
  const err = [];
  const origLog = console.log;
  const origError = console.error;
  const origExitCode = process.exitCode;
  console.log = (...args) => out.push(args.join(' '));
  console.error = (...args) => err.push(args.join(' '));
  try {
    await fn();
    return { out: out.join('\n'), err: err.join('\n'), exitCode: process.exitCode };
  } finally {
    console.log = origLog;
    console.error = origError;
    process.exitCode = origExitCode;
  }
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
    assert.strictEqual(Main.config.defaultCommand, 'help', 'the OMEGA default is help — setup is retired (#675)');
  });

  test('positional command name runs the matching module', async () => {
    const options = { _: ['version'] };
    await makeMain().process(options);
    assert.strictEqual(options.__ran, 'version');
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

  test('no positional or flag falls back to the default command (help)', async () => {
    // #675 retired `setup`, so the OMEGA default is help: a bare `omega` prints
    // the listing instead of silently running a command.
    const options = { _: [] };
    const { out } = await captured(() => makeMain().process(options));
    assert.strictEqual(options.__ran, undefined, 'a bare invocation runs no command');
    assert.match(out, /Usage: omega <command>/);
  });

  test('defaultCommand override is honored', async () => {
    const options = { _: [] };
    await makeMain({ defaultCommand: 'version' }).process(options);
    assert.strictEqual(options.__ran, 'version');
  });

  test('unknown positional prints the available-command listing and sets exit code 1 (no throw)', async () => {
    const { err, exitCode } = await captured(() => makeMain().process({ _: ['nope'] }));
    assert.match(err, /Unknown command "nope"/);
    assert.match(err, /Available: boom, install, refuse, setup, version/);
    assert.strictEqual(exitCode, 1);
  });

  test('a fallback handler runs a command that has no file, and a null one leaves the unknown answer', async () => {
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

    const { err, exitCode } = await captured(() => main.process({ _: ['nope'] }));
    assert.match(err, /Unknown command "nope"/);
    assert.strictEqual(exitCode, 1);

    await main.process({ _: ['version'] });
    assert.deepStrictEqual(asked, ['passed', 'nope'], 'a command with a file never asks the fallback');
  });

  test('command errors surface once (own stack, exit code 1) with no wrapper prefix or rethrow', async () => {
    const { err, exitCode } = await captured(() => makeMain().process({ _: ['boom'] }));
    assert.match(err, /kaboom/);
    // The other half of #706's rule: a BUG still prints its stack. The refusal
    // twin below asserts the absence, so this one asserts the presence — together
    // they pin the branch, which a message-only print would otherwise satisfy.
    assert.match(err, /\n\s+at /, 'a genuine error keeps its stack frames');
    assert.doesNotMatch(err, /Error executing command/);
    assert.strictEqual(exitCode, 1);
  });

  test('a crafted refusal prints its message alone — no stack under it (#706)', async () => {
    // A refused command renders the SAME way on every surface: the crafted lines,
    // nothing added. The stack belongs to a bug, and a refusal is not one.
    const { err, exitCode } = await captured(() => makeMain().process({ _: ['refuse'] }));
    assert.match(err, /refusing to scaffold into/);
    assert.doesNotMatch(err, /at Object/, 'a refusal never prints a stack frame');
    assert.doesNotMatch(err, /^Error: /m, 'nor the Error: prefix a stack carries');
    assert.strictEqual(exitCode, 1);
  });

  test('--help routes to the built-in help, never the default command', async () => {
    const options = { _: [], help: true };
    const { out } = await captured(() => makeMain().process(options));
    assert.strictEqual(options.__ran, undefined);
    assert.match(out, /Usage: omega <command>/);
    assert.match(out, /install \(-i, i, --install\)/);
    assert.match(out, /setup \(-s, --setup\)/);
  });

  test('--help beats a positional command — `omega deploy --help` must never RUN deploy', async () => {
    const options = { _: ['install'], help: true };
    const { out } = await captured(() => makeMain().process(options));
    assert.strictEqual(options.__ran, undefined);
    assert.match(out, /Usage: omega <command>/);
  });

  test('positional "help" and -h reach the same built-in help', async () => {
    const positional = await captured(() => makeMain().process({ _: ['help'] }));
    assert.match(positional.out, /Usage: omega <command>/);
    const shortFlag = await captured(() => makeMain().process({ _: [], h: true }));
    assert.match(shortFlag.out, /Usage: omega <command>/);
  });
});
