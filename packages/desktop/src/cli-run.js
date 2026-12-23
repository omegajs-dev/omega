/**
 * run(): the CLI body, shared by bin/omega (via dist/omega-bin.js, the
 * dispatcher) and cross-framework dispatch ('@omega.js/desktop/cli').
 */
// The value-less flags this CLI alone reads: every other flag takes the next token as its
// value. Those more CLIs read, and those of a verb that takes paths, are devkit's to declare.
const BOOLEAN_FLAGS = ['quick', 'q', 'find-window-id', 'open', 'tail', 'f'];

async function run() {
  // The router owns --help/--version, so both route through the alias table
  // and the router's built-in help.
  const argv = await require('@omega.js/devkit/cli-boot').bootCli({ packageName: '@omega.js/desktop', booleans: BOOLEAN_FLAGS });

  // Strip ELECTRON_RUN_AS_NODE: it leaks into our env from common parent processes
  // (e.g. VS Code's Claude Code extension) and makes every Electron binary we shell
  // to silently run as plain Node. Strip once at the CLI boundary.
  delete process.env.ELECTRON_RUN_AS_NODE;

  const cli = new (require('./cli.js'))(argv);

  return cli.process(argv);
}

module.exports = { run, BOOLEAN_FLAGS };

// Runnable as a file: the package's own `npm test` calls it directly, never through the dispatcher
if (require.main === module) require('@omega.js/devkit/omega-bin').exitWith(run());
