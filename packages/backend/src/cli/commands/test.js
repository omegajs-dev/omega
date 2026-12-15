/**
 * `omega test [--scope=brand|framework|all] [--filter=<text>] [paths]` in a
 * backend target: check the target, then through devkit's one entry check the
 * paths, read from the cwd, against each scope's suites before anything boots, stage the
 * target and boot or adopt the emulator, seed it and run each `test/_init.js`
 * setup once, then start the kit's runner over each scope one suite at a time
 * and exit with its code. The run's facts reach each suite through `emulator()`.
 * In the package itself the run is its own suites against the sandbox brand's backend target.
 * This file is the verb; the stack (test-stack.js), the seed (test-seed.js) and the
 * self-test project (test-self.js) are methods mixed into it, one concern per file.
 */
const BaseCommand = require('./base-command');
const jetpack = require('fs-jetpack');
const { setEnvironment } = require('@omega.js/config/environment');
const { shownPath } = require('@omega.js/devkit/typed-path');
const { runScopes, pathsInto } = require('@omega.js/devkit/test/run-kit');
const { readTestArgs } = require('@omega.js/devkit/test/scope');
const { exitFlushed } = require('@omega.js/devkit/test/exit');
const { startExtendedMode } = require('@omega.js/devkit/test/extended-mode-warning');
const { EXTENDED_MODE_LINES } = require('../../test/extended-mode-lines.js');
const { runTargetChecks } = require('../utils/target-checks');
const { stackMethods } = require('./test-stack.js');
const { seedMethods } = require('./test-seed.js');
const { selfTestMethods, BUNDLED_FIXTURE } = require('./test-self.js');
const { PACKAGE_ROOT } = require('../../utils/package-root.js');
const { declaredLanes } = require('../../utils/test-lanes.js');

// One emulator serves the run, so its suites run one at a time.
const POOL = 1;

class TestCommand extends BaseCommand {
  async execute() {
    const code = await this.run();
    // The run's firebase-admin and runner host hold handles open, so the verb ends the process
    exitFlushed(code);
    return code;
  }

  async run() {
    const self = this.main;
    const argv = self.argv;

    const selfTestProject = this.selfTestProject();
    const { scope, paths, filter, refused } = readTestArgs(argv, selfTestProject === null ? 'target' : 'package', declaredLanes(), { pool: POOL });
    if (refused !== null) {
      this.logError(refused);
      return 1;
    }
    // A lane's suites are the framework's, so a lane run is the framework scope
    if (argv.lane && argv.scope !== undefined && scope !== 'framework') {
      this.logError(`A --lane=${argv.lane} run is the framework scope: drop --scope=${scope}`);
      return 1;
    }

    // The verb, its setups and every suite read `testing`; the emulator child is booted for it too
    setEnvironment('testing', { env: this.env });

    // Tee THIS process to <targetRoot>/logs/test.log: the setup lines, the port
    // summary, the emulator boot, and the runner, whose output flows through this process's streams.
    this.attachVerbLog('test');

    // Set before the test-mode file is written below, so the running emulator follows it too
    if (argv.extended) startExtendedMode((line) => this.logWarning(line), EXTENDED_MODE_LINES, { env: this.env });

    // In the package itself: its own suites, against the sandbox brand's backend target.
    // What its setup linked comes back off however the run ends.
    const isSelfTest = selfTestProject !== null;
    const unlink = isSelfTest ? this.setupSelfTest(selfTestProject) : () => {};
    try {
      return await this.runProject({ isSelfTest, scope, paths, filter });
    } finally {
      unlink();
    }
  }

  /**
   * The run's checks, then every chosen scope's suites against its project.
   * @param {{isSelfTest: boolean, scope: string, paths: string[], filter: string|null}} options - What `run` read.
   * @returns {Promise<number>} The exit code.
   */
  async runProject({ isSelfTest, scope, paths, filter }) {
    const self = this.main;
    const argv = self.argv;

    if (isSelfTest && !jetpack.exists(self.firebaseProjectPath)) {
      this.logError(`The self-test's project is not at ${self.firebaseProjectPath}: set OMEGA_TEST_BOOT_PROJECT to a backend target`);
      return 1;
    }

    // The kit takes no path outside the folder it starts in, so a target suite cannot ride a lane run
    if (argv.lane && !isSelfTest) {
      const own = pathsInto(self.firebaseProjectPath, paths);
      if (own.length > 0) {
        this.logError(`A --lane=${argv.lane} run starts in @omega.js/backend and takes none of the target's suites: run ${own.map((one) => shownPath(one, { env: this.env })).join(' ')} in its own omega test`);
        return 1;
      }
    }

    // The target checks run before anything boots, healing what they can and
    // halting on what they cannot; the bundled fixture is no target to heal.
    if (self.firebaseProjectPath !== BUNDLED_FIXTURE) {
      // The scaffold first: a fresh target's firebase.json does not exist until it runs.
      await this.runEnsureTarget();
      this.ui.section('Target checks');
      await runTargetChecks(self);
    }

    // A lane run, like the package's own, is the framework scope.
    return runScopes({
      scope: argv.lane ? 'framework' : scope,
      own: isSelfTest,
      targetRoot: self.firebaseProjectPath,
      frameworkRoot: PACKAGE_ROOT,
      paths,
      filter,
      pool: POOL,
      env: this.env,
      log: (line) => this.log(line),
      error: (line) => this.logError(line),
      prepare: (runs, run) => this.prepareStack(runs, paths, run),
    });
  }
}

// The stack, the seed and the self-test project: methods on the instance, each concern in its own file.
Object.assign(TestCommand.prototype, stackMethods, seedMethods, selfTestMethods);

module.exports = TestCommand;
