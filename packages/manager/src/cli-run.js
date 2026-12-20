/**
 * run(): the manager CLI body ('@omega.js/manager/cli'). At a brand root every
 * framework's `omega` bin hands over here, so a brand-level command fans out over
 * targets/*. The manager ships that bin too, so a fresh clone with no framework
 * installed lands here for `npx omega onboard`, whose handoff spawns this file
 * directly as its manage child.
 */

// The value-less flags this CLI owes the parse: every other flag takes the next
// token as its value (`omega manage --service publishing`). Those of a verb that
// takes paths are on its verb row. `--reset-assets` is not here: it takes a value
// (bare resets both kinds, `=logos`/`=templates` names one).
const BOOLEAN_FLAGS = [
  'continue-on-error', 'dry-run', 'execute', 'manage', 'all', 'full', 'verify', 'publish',
  'verbose', 'strict', 'major', 'force', 'force-fresh', 'local', 'dev', 'json',
];

async function run() {
  // Local-dist freshness guard: a stale locally-linked dist rebuilds and the
  // invocation re-execs once, so no command ever runs stale framework code
  await require('@omega.js/devkit/local').freshnessBoot({ packageName: '@omega.js/manager' });

  // Boot preludes: the cheap, non-interactive checks every verb passes through,
  // filtered by the verb about to run
  require('@omega.js/devkit/preludes').runPreludes({ args: process.argv.slice(2), targetDir: process.cwd() });

  // The router owns --help/--version, so `-v`/`--version` reach our version
  // command through the alias table.
  const argv = require('@omega.js/devkit/argv').parseArgv(process.argv.slice(2), { booleans: BOOLEAN_FLAGS });
  const cli = new (require('./cli.js'))(argv);

  return cli.process(argv);
}

module.exports = { run, BOOLEAN_FLAGS };

if (require.main === module) require('@omega.js/devkit/omega-bin').exitWith(run());
