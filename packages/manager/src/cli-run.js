/**
 * run(): the manager CLI body ('@omega.js/manager/cli'). At a brand root every
 * framework's `omega` bin hands over here, so a brand-level command fans out over
 * targets/*. The manager ships that bin too, so a fresh clone with no framework
 * installed lands here for `npx omega onboard`, whose handoff spawns this file
 * directly as its manage child.
 */

// The value-less flags this CLI alone reads: every other flag takes the next token as its
// value (`omega manage --service publishing`). Those more CLIs read, and those of a verb that
// takes paths, are devkit's to declare. `--reset-assets` is not here: it takes a value
// (bare resets both kinds, `=logos`/`=templates` names one).
const BOOLEAN_FLAGS = [
  'continue-on-error', 'execute', 'manage', 'all', 'full', 'verify', 'verbose', 'force', 'dev', 'json',
];

async function run() {
  // The router owns --help/--version, so `-v`/`--version` reach our version
  // command through the alias table.
  const argv = await require('@omega.js/devkit/cli-boot').bootCli({ packageName: '@omega.js/manager', booleans: BOOLEAN_FLAGS });
  const cli = new (require('./cli.js'))(argv);

  return cli.process(argv);
}

module.exports = { run, BOOLEAN_FLAGS };

if (require.main === module) require('@omega.js/devkit/omega-bin').exitWith(run());
