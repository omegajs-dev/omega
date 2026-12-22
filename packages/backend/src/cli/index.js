const os = require('os');
const path = require('path');
// The universal flag declarations live in ONE exported set (./flags.js) so the
// parse and its regression test cannot drift. The command table owns
// --help/--version, so this module-level parse claims neither. Mirrors the
// router frameworks' cli-run.
const { BOOLEAN_FLAGS, MULTIPLE_FLAGS } = require('./flags');
const { parseArgv, approveQuestions } = require('@omega.js/devkit/argv');
const argv = parseArgv(process.argv.slice(2), {
  booleans: BOOLEAN_FLAGS,
  multiples: MULTIPLE_FLAGS,
});
const { isInside } = require('@omega.js/devkit/typed-path');
const _ = require('lodash');

// Abort if running from ~/node_modules (accidental home directory install)
const _homeDir = os.homedir();
if (isInside(path.join(_homeDir, 'node_modules'), __dirname)) {
  console.error(`\nERROR: @omega.js/backend is running from ~/node_modules (home directory install).`);
  console.error(`This shadows the local project copy. Fix:`);
  console.error(`  rm -rf ~/node_modules ~/package.json ~/package-lock.json\n`);
  process.exit(1);
}

// The dispatchable surface lives in ONE table, read by both the dispatch loop
// below and `omega help` — the listing cannot drift from what dispatches.
const { COMMANDS, matchCommand, defaultCommand, buildHelpText } = require('./command-table');
const { PACKAGE_JSON } = require('../utils/package-root.js');

function Main() {}

/**
 * Dispatch one command line.
 * @param {string[]} args - The whole `process.argv`.
 * @param {object} [options]
 * @param {object} [options.env] - The environment the command is built with (default: process.env).
 * @returns {Promise<number>} The command's exit code, 0 when it answered none.
 */
Main.prototype.process = async function (args, { env = process.env } = {}) {
  const self = this;
  self.options = {};
  self.argv = argv;
  // Not enumerable: a CLI that is itself printed must show no env value
  Object.defineProperty(self, 'env', { value: env, configurable: true });
  approveQuestions(self.argv, self.env);
  // The dispatcher stands at the target's root before it starts this CLI
  self.firebaseProjectPath = process.cwd();
  self.testCount = 0;
  self.testTotal = 0;
  self.warnCount = 0;
  self.default = {};
  self.packageJSON = PACKAGE_JSON;
  self.default.version = self.packageJSON.version;

  // Parse arguments into options
  for (let i = 0; i < args.length; i++) {
    self.options[args[i]] = true;
  }

  // Dispatch down the command table, in order: the first match wins, and its
  // returned number is the exit code (0 when it returns none).
  const exitCodeOf = (code) => (typeof code === 'number' ? code : 0);
  for (const command of COMMANDS) {
    const matched = matchCommand(command, self.options);
    if (matched) {
      return exitCodeOf(await command.run(self, matched, command));
    }
  }

  // Nothing matched. run.js passes the full process.argv, so the command tokens
  // start at index 2. A bare invocation runs the table's default command, or
  // prints the listing when no entry claims that slot.
  const commandArgs = args.slice(2);
  if (commandArgs.length === 0) {
    const fallback = defaultCommand();
    if (fallback) {
      return exitCodeOf(await fallback.run(self));
    }

    console.log(buildHelpText());
    return 0;
  }

  console.error(`Unknown command "${commandArgs.join(' ')}".`);
  console.error(buildHelpText());
  return 1;
};

// Test method for setup command
Main.prototype.test = async function(name, fn, fix, args) {
  const self = this;
  const chalk = require('chalk').default;
  const ui = require('./utils/ui');

  // Prints `    [N] <symbol> <name>` — the OMEGA-style per-check status line
  // (indented one level under the `[CHECKS]` section label). The `[N]` bracket
  // is padded to the width of the total check count so single- and double-digit
  // numbers (`[1] ` … `[13]`) keep the symbols/names aligned.
  const indexWidth = String(self.testTotalExpected || 99).length;
  const printLine = (index, kind, label) => {
    const colorByKind = { pass: chalk.green, fail: chalk.red, warn: chalk.yellow };
    const color = colorByKind[kind] || chalk.white;
    const suffix = label ? ` ${chalk.dim(label)}` : '';
    const bracket = `[${index}]`.padEnd(indexWidth + 2, ' ');
    console.log(`${ui.indent(2)}${chalk.dim(bracket)} ${color(ui.SYMBOLS[kind])} ${name}${suffix}`);
  };

  const passed = await fn();

  // A check that returns an Error is a hard, unrecoverable failure (e.g. rules
  // kept inside firebase.json). Print it cleanly and stop: no auto-fix is possible.
  if (passed instanceof Error) {
    self.testTotal++;
    printLine(self.testTotal, 'fail', '');
    const message = passed.message || String(passed);
    ui.status('fail', chalk.red(message), { level: 3 });
    if (self.setupSummary) { self.setupSummary.fail(name, [chalk.red(message)]); }
    self.haltSetup();
    return;
  }

  // A check that returns 'warn' is a non-blocking failure — reported in the
  // summary but does not halt setup. The warning details come from args.details
  // (an array of pre-formatted lines) set by the caller.
  if (passed === 'warn') {
    self.testTotal++;
    self.warnCount++;
    printLine(self.testTotal, 'warn', '');
    const details = (args && typeof args.details === 'function') ? args.details() : (args && args.details) || [];
    for (const line of details) {
      ui.status('warn', chalk.yellow(line), { level: 3 });
    }
    if (self.setupSummary) { self.setupSummary.warn(name, details.map(d => chalk.yellow(d))); }
    return;
  }

  if (passed) {
    self.testCount++;
    self.testTotal++;
    if (self.setupSummary) { self.setupSummary.pass(); }
    printLine(self.testTotal, 'pass', '');
    return;
  }

  // Failed → attempt a fix.
  self.testTotal++;
  printLine(self.testTotal, 'warn', '— fixing…');

  try {
    await fix(self, args);
    self.testCount++;
    if (self.setupSummary) { self.setupSummary.pass(); }
    ui.status('pass', chalk.green('fixed'), { level: 3 });
  } catch (e) {
    // The fix couldn't complete. `e.summaryDetails` (if present) is an array of
    // pre-formatted detail lines the failing check wants surfaced in the summary.
    const message = e && e.message ? e.message : String(e);
    const details = (e && Array.isArray(e.summaryDetails)) ? e.summaryDetails : [chalk.red(message)];
    ui.status('fail', chalk.red(`Could not fix: ${message}`), { level: 3 });
    if (self.setupSummary) { self.setupSummary.fail(name, details); }

    if (self.options['--continue']) {
      ui.status('warn', chalk.yellow('Continuing despite error (--continue flag)'), { level: 3 });
      return;
    }

    self.haltSetup();
  }
};

// Halt the setup run on an unfixable failure. The failing check must already be
// recorded via `setupSummary.fail(...)` by the caller; this prints the summary
// block + a re-run hint and exits with code 1 — instead of rejecting a promise
// with no reason (which surfaced as an ugly `UnhandledPromiseRejection: undefined`).
Main.prototype.haltSetup = function() {
  if (this.setupSummary) {
    this.setupSummary.print({ hint: `Fix the above, then run ${require('chalk').default.bold('npx omega test')} again.` });
  }

  process.exit(1);
};

module.exports = Main;
