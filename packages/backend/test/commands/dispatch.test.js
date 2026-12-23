/**
 * CLI dispatch pins, the tail of Main.process()'s dispatch loop: help never
 * falls through to a command, the unknown path names the command and sets a
 * failing exit code, a bare invocation prints the listing (no entry claims the
 * default slot), and `clean` is accepted bare alongside `clean:npm`.
 *
 * Help is GENERATED from the command table both halves read, so a command can
 * never dispatch without appearing in the listing.
 */

const Main = require('../../dist/cli/index.js');
const table = require('../../dist/cli/command-table.js');
const BuildCommand = require('../../dist/cli/commands/build.js');
const { BOOLEAN_FLAGS, MULTIPLE_FLAGS } = require('../../dist/cli/flags.js');
const { parseArgv } = require('../../dist/vendor/devkit/argv.js');
const assert = require('node:assert/strict');
const { describe, test, captureConsole } = require('@omega.js/backend/test');

/** Dispatch the words typed after `omega` as the boot does: the raw line beside the same line parsed. */
const dispatch = (...words) => new Main().process(['node', 'script', ...words], {
  argv: parseArgv(words, { booleans: BOOLEAN_FLAGS, multiples: MULTIPLE_FLAGS }),
});

// What a process() call prints, for the rest of the case, and the exit code it answers.
async function captured(t, fn) {
  const out = captureConsole(t, ['log']);
  const err = captureConsole(t, ['error']);
  const exitCode = await fn();
  return { out: out.join('\n'), err: err.join('\n'), exitCode };
}

describe('CLI dispatch — help, unknown-command, and default-verb behavior', () => {
  test('help-prints-the-command-listing-and-runs-nothing', async (t) => {
    const { out, exitCode } = await captured(t, () => dispatch('--help'));
    assert.ok(out.includes('Usage: omega <command>'), 'help prints the usage banner');
    assert.ok(!out.includes('setup'), 'help does not list the retired setup command');
    assert.strictEqual(exitCode, 0, 'help is not an error');
  });

  test('unknown-command-prints-listing-and-returns-exit-code-1', async (t) => {
    const { err, exitCode } = await captured(t, () => dispatch('dpeloy'));
    assert.ok(err.includes('Unknown command "dpeloy"'), 'names the unknown command');
    assert.ok(err.includes('Usage: omega <command>'), 'prints the command listing');
    assert.strictEqual(exitCode, 1, 'unknown command is a failing exit');
  });

  test('bare-invocation-prints-help-and-clean-is-accepted-bare', async (t) => {
    // The terminal branch runs whatever the table marks default. Nothing
    // claims the slot, so a bare `omega` prints the listing instead of
    // silently running a command.
    assert.strictEqual(table.defaultCommand(), undefined, 'no command claims the default slot');
    assert.strictEqual(table.COMMANDS.filter((command) => command.default).length, 0, 'no command is marked default');

    const { out, exitCode } = await captured(t, () => dispatch());
    assert.ok(out.includes('Usage: omega <command>'), 'a bare invocation prints the listing');
    assert.strictEqual(exitCode, 0, 'a bare invocation is not an error');

    const clean = table.COMMANDS.find((command) => command.name === 'clean');
    assert.ok(clean, 'bare `clean` is a dispatchable command');
    assert.ok(table.tokensOf(clean).includes('clean:npm'), '`clean:npm` dispatches the same command');
  });

  test('every-dispatchable-token-appears-in-the-help-listing', async () => {
    const help = table.buildHelpText();

    for (const command of table.COMMANDS) {
      for (const token of table.tokensOf(command)) {
        assert.ok(help.includes(token), `help lists the "${token}" token`);
      }
      for (const arg of Object.keys(command.args || {})) {
        assert.ok(help.includes(arg), `help lists the "${command.name} ${arg}" argument`);
      }
      assert.ok(command.description, `${command.name} carries a description`);
      assert.strictEqual(typeof command.run, 'function', `${command.name} dispatches to something`);
    }
  });

  test('help-is-generated-from-the-table-not-hand-written', async (t) => {
    // Add a command to the live table: if help were hand-maintained the new
    // command would dispatch invisibly.
    const probe = { name: 'zzz-probe-command', description: 'probe', run: () => {} };
    table.COMMANDS.push(probe);

    try {
      assert.ok(table.buildHelpText().includes('zzz-probe-command'), 'a new table entry appears in help with no edit to the listing');

      const { out } = await captured(t, () => dispatch('--help'));
      assert.ok(out.includes('zzz-probe-command'), '`omega help` prints the generated listing');
    } finally {
      table.COMMANDS.splice(table.COMMANDS.indexOf(probe), 1);
    }

    assert.ok(!table.buildHelpText().includes('zzz-probe-command'), 'the probe is gone again');
  });

  test('a-command-reads-its-flags-from-the-parsed-line-it-is-handed-never-from-this-process', async () => {
    let read;
    const probe = { name: 'zzz-probe-flags', description: 'probe', run: (self) => { read = new BuildCommand(self).argv; } };
    table.COMMANDS.push(probe);
    try {
      await dispatch('zzz-probe-flags', '--production', 'users/abc123', '--where', 'a==1');
    } finally {
      table.COMMANDS.splice(table.COMMANDS.indexOf(probe), 1);
    }

    assert.deepStrictEqual(read, { _: ['zzz-probe-flags', 'users/abc123'], production: true, where: 'a==1' });
  });
});
