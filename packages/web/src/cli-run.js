/**
 * run() — the omega bin body for @omega.js/web, shared by bin/omega (via
 * src/omega-bin.js) and cross-framework dispatch ('@omega.js/web/cli').
 */
// The value-less flags this CLI alone reads: every other flag takes the next token as its
// value. Those more CLIs read, and those of a verb that takes paths, are devkit's to declare.
const BOOLEAN_FLAGS = ['a'];

async function run() {
  // The router owns --help/--version, so `-v`/`--version` reach our version
  // command through the alias table.
  const argv = await require('@omega.js/devkit/cli-boot').bootCli({ packageName: '@omega.js/web', booleans: BOOLEAN_FLAGS });
  const cli = new (require('./cli.js'))(argv);

  return cli.process(argv);
}

module.exports = { run, BOOLEAN_FLAGS };

// Runnable as a file, never through the dispatcher: web's own suites start a verb in a staged target this way
if (require.main === module) require('@omega.js/devkit/omega-bin').exitWith(run());
