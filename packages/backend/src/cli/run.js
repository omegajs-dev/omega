/**
 * run(): the CLI body, shared by bin/omega (via dist/omega-bin.js, the
 * dispatcher) and cross-framework dispatch ('@omega.js/backend/cli').
 */
/**
 * Run the CLI on process.argv.
 * @returns {Promise<number>} The exit code the command answers; the bin entry sets it
 */
async function run() {
  // Local-dist freshness guard: a stale locally-linked dist rebuilds and the
  // invocation re-execs once, so no command ever runs stale framework code
  await require('@omega.js/devkit/local').freshnessBoot({ packageName: '@omega.js/backend' });

  // Boot preludes: the cheap, non-interactive checks every verb passes through,
  // filtered by the verb about to run (#890)
  require('@omega.js/devkit/preludes').runPreludes({ verb: process.argv[2], targetDir: process.cwd() });

  const Main = new (require('./index.js'))(process.argv);

  try {
    return await Main.process(process.argv);
  } catch (e) {
    // A stopped run ended what it started and cleaned up on the way here: its code is the whole answer
    if (e && e.stopped) process.exit(e.exitCode);

    // A crafted refusal (devkit scaffold-guard.js) prints its message alone, the
    // same way every other framework's CLI prints it — one presentation for a
    // refused command, never a failure's ✗ on one surface and plain lines on the
    // next (#706).
    if (e && e.refusal) {
      console.error(e.message);
      process.exit(1);
    }

    // Print a clean one-line error instead of Node's raw UnhandledPromiseRejection
    // dump. Commands that intend a hard stop should `process.exit(1)` themselves
    // (e.g. setup's haltSetup); this is the catch-all backstop.
    const chalk = require('chalk').default;
    console.error(chalk.red(`\n✗ ${e && e.message ? e.message : e}`));
    process.exit(1);
  }
}

module.exports = { run };

// Runnable as a file: the package's own `npm test` calls it directly, never through the dispatcher
if (require.main === module) require('@omega.js/devkit/omega-bin').exitWith(run());
