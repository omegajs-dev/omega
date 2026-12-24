/**
 * target-checks: CHECK the target, healing what it can (`ensureTarget()`
 * writes the missing local files). The checks ride `omega test` and `omega
 * dev` and are local-only: no check reads or writes the live project. The
 * registry under cli/commands/setup-tests runs before the emulator boots, and
 * a check nothing can fix halts the run.
 *
 * The registry reads its state off the `main` object (`self.package`,
 * `self.gitignore`, `self.omegaConfigJSON`, `self.projectId`), so `loadFiles`
 * below is the preamble every run needs.
 */
const chalk = require('chalk').default;
const jetpack = require('fs-jetpack');
const omegaConfig = require('@omega.js/config');

const ui = require('./ui');
const { loadJSON, hasContent } = require('../commands/setup-tests/helpers.js');

/**
 * Load the target files every check reads onto `main`.
 *
 * @param {object} main - The CLI's Main instance (firebaseProjectPath, and `env`, process.env unless given).
 * @returns {object} The same main, for chaining.
 */
function loadFiles(main) {
  // THE target manifest (target root — scripts + runtime deps; the staged
  // dist/package.json derives from it at stage time)
  main.package = loadJSON(`${main.firebaseProjectPath}/package.json`);
  main.firebaseJSON = loadJSON(`${main.firebaseProjectPath}/firebase.json`);
  main.firebaseRC = loadJSON(`${main.firebaseProjectPath}/.firebaserc`);
  // Target root: where setup-tests/remoteconfig-template-file.js writes it.
  main.remoteconfigJSON = loadJSON(`${main.firebaseProjectPath}/remoteconfig.template.json`);
  main.projectPackage = main.package;
  // Throws on a secret or a parse error: the checks ARE the audit, so a hard
  // failure is right here. A brand target carries no file of its own, and the
  // brand root's config resolves alone.
  main.omegaConfigJSON = (omegaConfig.hasOmegaConfig(main.firebaseProjectPath)
    || omegaConfig.findBrandRoot(main.firebaseProjectPath))
    ? omegaConfig.loadConfig(main.firebaseProjectPath, 'backend', { env: main.env }).config
    : {};
  main.gitignore = jetpack.read(`${main.firebaseProjectPath}/.gitignore`) || '';

  return main;
}

/**
 * Run the check registry against the target, healing what it can.
 *
 * Every check reports through `main.test()` — pass, warn, or fix-then-pass —
 * and an unfixable one calls `main.haltSetup()`, which prints the summary and
 * exits 1. Loud by design: a target that cannot be made whole must not go on
 * to boot an emulator against it.
 *
 * @param {object} main - The CLI's Main instance.
 * @returns {Promise<{ passed: boolean, total: number }>}
 */
async function runTargetChecks(main) {
  const testRegistry = require('../commands/setup-tests');

  // Fresh state for this run (the check runner records into the summary and
  // prints it on a hard failure; we print it here on success).
  main.testCount = 0;
  main.testTotal = 0;
  main.warnCount = 0;
  main.setupSummary = new ui.Summary().start();

  loadFiles(main);

  if (!hasContent(main.package)) {
    ui.status('fail', `Missing ${chalk.bold('package.json')} at the target root`);
    ui.note(`Run an OMEGA verb from a backend target root (a package.json with the ${chalk.bold('@omega.js/backend')} dependency).`);
    process.exit(1);
  }

  // Resolve project info: the checks read projectId (demo-* gating, console
  // URLs). ensureTarget() guarantees .firebaserc.
  main.projectId = main.firebaseRC.projects?.default;
  main.projectUrl = `https://console.firebase.google.com/project/${main.projectId}`;
  main.apiUrl = omegaConfig.apiAddress(main.omegaConfigJSON.brand?.url || '', main.projectId);

  const tests = testRegistry.getTests({
    main,
    package: main.package,
    packageJSON: main.packageJSON,
    gitignore: main.gitignore,
  });

  // Expose the total count so the per-check `[N]` prefix can right-align its
  // width (single- vs double-digit indices stay aligned).
  main.testTotalExpected = tests.length;

  for (const test of tests) {
    await main.test(
      test.getName(),
      async () => test.run(),
      async () => test.fix(),
      { details: () => test.getWarning() },
    );
  }

  main.setupSummary.print();

  return { passed: main.testCount + main.warnCount === main.testTotal, total: main.testTotal };
}

module.exports = { runTargetChecks, loadFiles };
