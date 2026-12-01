// Unit tests for src/cli-router.js — the shared framework CLI dispatcher.
//
// Fixture command modules live in test/fixtures/cli-commands/; each records its
// run by mutating the options object the test passes in (no globals), matching
// the real command contract: module.exports = async (options) => {}.

const { describe, test, expect } = require('@omega.js/devkit/test');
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
    expect(typeof createCliRouter).toBe('function');
  });

  test('throws without commandsDir', () => {
    expect(() => createCliRouter({})).toThrow(/commandsDir is required/);
  });

  test('exposes the resolved dispatch table as Main.config', () => {
    const Main = createCliRouter({ commandsDir: COMMANDS_DIR, aliases: ALIASES });
    expect(Main.config.commandsDir).toBe(COMMANDS_DIR);
    expect(Main.config.aliases).toStrictEqual(ALIASES);
    expect(Main.config.defaultCommand, 'the OMEGA default is help — setup is retired (#675)').toBe('help');
  });

  test('positional command name runs the matching module', async () => {
    const options = { _: ['version'] };
    await makeMain().process(options);
    expect(options.__ran).toBe('version');
  });

  test('positional alias resolves to its command', async () => {
    const options = { _: ['i'] };
    await makeMain().process(options);
    expect(options.__ran).toBe('install');
  });

  test('flag-style alias resolves to its command', async () => {
    const options = { _: [], v: true };
    await makeMain().process(options);
    expect(options.__ran).toBe('version');
  });

  test('no positional or flag falls back to the default command (help)', async () => {
    // #675 retired `setup`, so the OMEGA default is help: a bare `omega` prints
    // the listing instead of silently running a command.
    const options = { _: [] };
    const { out } = await captured(() => makeMain().process(options));
    expect(options.__ran, 'a bare invocation runs no command').toBe(undefined);
    expect(out).toMatch(/Usage: omega <command>/);
  });

  test('defaultCommand override is honored', async () => {
    const options = { _: [] };
    await makeMain({ defaultCommand: 'version' }).process(options);
    expect(options.__ran).toBe('version');
  });

  test('unknown positional prints the available-command listing and sets exit code 1 (no throw)', async () => {
    const { err, exitCode } = await captured(() => makeMain().process({ _: ['nope'] }));
    expect(err).toMatch(/Unknown command "nope"/);
    expect(err).toMatch(/Available: boom, install, refuse, setup, version/);
    expect(exitCode).toBe(1);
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
    expect(options.__ran).toBe('fallback');

    const { err, exitCode } = await captured(() => main.process({ _: ['nope'] }));
    expect(err).toMatch(/Unknown command "nope"/);
    expect(exitCode).toBe(1);

    await main.process({ _: ['version'] });
    expect(asked, 'a command with a file never asks the fallback').toStrictEqual(['passed', 'nope']);
  });

  test('command errors surface once (own stack, exit code 1) with no wrapper prefix or rethrow', async () => {
    const { err, exitCode } = await captured(() => makeMain().process({ _: ['boom'] }));
    expect(err).toMatch(/kaboom/);
    // The other half of #706's rule: a BUG still prints its stack. The refusal
    // twin below asserts the absence, so this one asserts the presence — together
    // they pin the branch, which a message-only print would otherwise satisfy.
    expect(err, 'a genuine error keeps its stack frames').toMatch(/\n\s+at /);
    expect(err).not.toMatch(/Error executing command/);
    expect(exitCode).toBe(1);
  });

  test('a crafted refusal prints its message alone — no stack under it (#706)', async () => {
    // A refused command renders the SAME way on every surface: the crafted lines,
    // nothing added. The stack belongs to a bug, and a refusal is not one.
    const { err, exitCode } = await captured(() => makeMain().process({ _: ['refuse'] }));
    expect(err).toMatch(/refusing to scaffold into/);
    expect(err, 'a refusal never prints a stack frame').not.toMatch(/at Object/);
    expect(err, 'nor the Error: prefix a stack carries').not.toMatch(/^Error: /m);
    expect(exitCode).toBe(1);
  });

  test('--help routes to the built-in help, never the default command', async () => {
    const options = { _: [], help: true };
    const { out } = await captured(() => makeMain().process(options));
    expect(options.__ran).toBe(undefined);
    expect(out).toMatch(/Usage: omega <command>/);
    expect(out).toMatch(/install \(-i, i, --install\)/);
    expect(out).toMatch(/setup \(-s, --setup\)/);
  });

  test('--help beats a positional command — `omega deploy --help` must never RUN deploy', async () => {
    const options = { _: ['install'], help: true };
    const { out } = await captured(() => makeMain().process(options));
    expect(options.__ran).toBe(undefined);
    expect(out).toMatch(/Usage: omega <command>/);
  });

  test('positional "help" and -h reach the same built-in help', async () => {
    const positional = await captured(() => makeMain().process({ _: ['help'] }));
    expect(positional.out).toMatch(/Usage: omega <command>/);
    const shortFlag = await captured(() => makeMain().process({ _: [], h: true }));
    expect(shortFlag.out).toMatch(/Usage: omega <command>/);
  });
});
