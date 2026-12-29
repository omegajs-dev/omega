/**
 * The backend test verb's stack: stage the target, load its config, open a lane,
 * and bring the stack up (none on a custom-server backend, the running emulator
 * when it proves it is this project's and no test run's, else its own). Methods
 * mixed into TestCommand (test.js) with `Object.assign(TestCommand.prototype, ...)`,
 * so they stay on the instance.
 */
const path = require('path');
const fs = require('fs');
const chalk = require('chalk').default;
const jetpack = require('fs-jetpack');
const { loadEmulatorPorts } = require('./setup-tests/emulator-config');
const { readPortsFile, clearPortsFile, portsToEnv, CLASSIC_PORTS, STRIPE_API_VERSION } = require('@omega.js/config');
const { suitePaths } = require('@omega.js/devkit/test/run-kit');
const { LANE_ENV } = require('@omega.js/devkit/test/declared-lanes');
const { emulatorAdmin } = require('../../test/emulator-admin.js');
const { checkRecords } = require('../../test/record-check.js');
const { writeTestMode, captureSyncedEnv } = require('../../test/utils/test-mode-file');
const { declaredLanes } = require('../../utils/test-lanes.js');
const { runEnv } = require('../utils/test-run.js');
const { STAGED_DIR } = require('../utils/stage-functions');
const { decideEmulatorAdoption, readHubLocatorProjectId } = require('../utils/emulator-adoption.js');
const EmulatorCommand = require('./emulator');
const { isCustomProject, refuseWhenToolsMissing } = require('../utils/project-type');
const { PACKAGE_ROOT } = require('../../utils/package-root.js');
const { envReader } = require('../../omega/libraries/env.js');

const stackMethods = {
  /**
   * The run's once-only work, after its paths are checked: stage the target, load
   * its config, open a lane, and bring the stack up (none on a custom-server
   * backend, the running emulator when it proves it is this project's and no test
   * run's, else its own), the lane's forwarder on its resolved ports.
   * @param {Array<{root: string, paths: string[]}>} runs - The planned runs runScopes hands its prepare.
   * @param {string[]} paths - The paths as typed.
   * @param {object} [run] - runScopes' own, as bootEmulator takes it.
   * @returns {Promise<object>} runScopes' prepare answer: an exit code, or the runs
   *   with a lane's folder or the package's own suites, the stack's env, the seed
   *   standing in for the setups, the check of what the suites stored, and the teardown.
   */
  async prepareStack(runs, paths, run) {
    const self = this.main;
    const argv = self.argv;

    // functions/ is staged output (src/dist pillar): stage fresh so the run
    // reads current src + composed config, the adopt path included.
    await this.ensureStaged({ environment: 'testing' });

    // Determine the project directory
    const projectDir = self.firebaseProjectPath;
    const functionsDir = path.join(projectDir, STAGED_DIR);

    this.log(chalk.gray(`  Test mode: ${this.env.TEST_EXTENDED_MODE ? 'extended (real external APIs)' : 'normal (external APIs skipped)'}`));

    // The published port map of a running `npm start` wins, the one stack a run joins: it may have
    // bumped off the firebase.json values (second-brand boot). No live map: firebase.json or classic
    // (and the auto-start path re-resolves after boot). Another test run's is read to keep out of its way.
    const startPorts = readPortsFile(projectDir, { env: {} });
    const testPorts = readPortsFile(projectDir, { env: { OMEGA_TEST_PORTS: 'true' } });
    const emulatorPorts = { ...loadEmulatorPorts(projectDir), ...startPorts };

    // Load project configuration
    const projectConfig = this.loadProjectConfig(functionsDir, argv);
    if (!projectConfig) {
      // A config-validation abort fails the run: a bare return would read as a
      // green run to any script chaining on the exit code.
      return { exitCode: 1 };
    }

    // A lane is off by default, its gate refusing in one line and a clean exit (a skip).
    // A lane run is its lane's suites beside any typed paths; a framework run with no path is every own suite but the lanes.
    let planned = runs;
    if (argv.lane) {
      const gate = this.openLane(argv.lane);

      if (!gate.open) {
        return { exitCode: gate.code };
      }

      this.lane = gate;
      const lanePath = `test/${gate.laneModule.LANE}`;
      planned = runs.map((each) => ({ ...each, paths: paths.length > 0 ? [...each.paths, lanePath] : [lanePath] }));
    } else if (paths.length === 0) {
      planned = runs.map((each) => (each.root === PACKAGE_ROOT ? { ...each, paths: this.ownSuitePaths() } : each));
    }

    // Every request goes to the hosting URL, whose rewrites reach omega_api
    const testConfig = {
      ...projectConfig,
      apiUrl: `http://127.0.0.1:${emulatorPorts.hosting}`,
      projectDir,
      emulatorPorts,
      custom: isCustomProject(projectDir, { env: this.env }),
    };

    const stack = await this.upStack(testConfig, { startPorts, testPorts }, run);
    if (stack.exitCode !== undefined) return stack;

    let lane;
    try {
      lane = await this.startLane(stack.config, run);
    } catch (error) {
      await stack.done();
      throw error;
    }

    // Where this command's own firebases log, and they are all up: one that a suite starts logs in its own target
    delete this.env.FIREBASE_DEBUG_PATH;
    const env = runEnv(stack.config, lane.env);
    Object.assign(this.env, env);
    // firebase-admin and a brand's `test/_init.js` run in this process and read the stack's hosts from `process.env` alone
    Object.assign(process.env, env);
    return {
      runs: planned,
      env,
      setup: (roots) => this.seedStack(stack.config, roots),
      // A custom-server backend has no emulator to read
      check: stack.config.custom ? undefined : () => this.checkStack(stack.config),
      done: async (stopped) => {
        lane.stop();
        await stack.done(stopped);
      },
    };
  },

  /**
   * Hold the documents the suites left in the emulator to omega's own field names.
   * @param {object} config - The run's config, its ports the ones the stack took.
   * @returns {Promise<{exitCode: number}>} 1 once a document breaks them, each fault an error line.
   */
  async checkStack(config) {
    const { projectId, storageBucket } = config.cloud.config;
    const admin = await emulatorAdmin(projectId, config.emulatorPorts, storageBucket);
    const faults = await checkRecords({ admin, records: config.records });

    faults.forEach((line) => this.logError(line));

    return { exitCode: faults.length > 0 ? 1 : 0 };
  },

  /**
   * Bring the run's stack up: none on a custom-server backend, the running
   * emulator when it proves it is this project's and no test run's, else one of its own.
   * @param {object} config - The run's config, its ports the expected ones.
   * @param {{startPorts: object|null, testPorts: object|null}} published - The port maps of a running `npm start` and of another test run.
   * @param {object} [run] - runScopes' own, as bootEmulator takes it.
   * @returns {Promise<{exitCode: number}|{config: object, done: function(boolean=): Promise<void>}>} The run's
   *   config, its ports the ones the stack took, and the stack's teardown, told whether a stop ended the run; or the code to end on.
   */
  async upStack(config, { startPorts, testPorts }, run) {
    const { projectDir, emulatorPorts } = config;
    const kept = { config, done: async () => {} };

    // A custom-server backend has no emulator to boot: the suites run straight
    // away, and one that needs the emulator fails on its own
    if (config.custom) {
      this.log(chalk.cyan('Custom-server backend: running the suites with no emulator'));
      return kept;
    }

    // Adopt the running emulator only when it PROVES it is ours: a listener on
    // the functions port is not evidence of ownership.
    const portInUse = await this.isEmulatorRunning(emulatorPorts);
    const adoption = decideEmulatorAdoption({
      portInUse: portInUse,
      ownsPortsFile: startPorts?.functions === emulatorPorts.functions,
      // A test run is the stack in question when nobody else is on the usual port
      testRun: testPorts !== null && (!portInUse || testPorts.functions === emulatorPorts.functions),
      runningProjectId: portInUse ? this.readRunningProjectId(emulatorPorts) : null,
      expectedProjectId: config.cloud?.config?.projectId || null,
    });

    if (adoption.adopt) {
      this.log(chalk.cyan('Running tests against EXISTING emulator'));

      // Its functions watch this file and take the run's mode, within half a second at the latest
      writeTestMode(projectDir, captureSyncedEnv({ env: this.env }), { env: portsToEnv(emulatorPorts) });

      // A clean emulator.log for this run, when the running emulator watches for the ask
      await this.requestEmulatorLogReset(projectDir);

      this.logPorts(emulatorPorts);
      return kept;
    }

    if (adoption.reason === 'test-run') {
      this.log(chalk.yellow(`  Another test run of this project is up (hosting ${testPorts.hosting}), with a database of its own: starting one for this run.`));
    } else if (adoption.reason === 'project-mismatch') {
      this.log(chalk.yellow(`  Port ${emulatorPorts.functions} belongs to project "${adoption.runningProjectId}", not "${config.cloud?.config?.projectId}": booting this project's own emulator on free ports.`));
    } else if (adoption.reason === 'unidentified') {
      this.log(chalk.yellow(`  Port ${emulatorPorts.functions} is in use by a listener that does not identify itself: booting this project's own emulator on free ports.`));
    }

    this.log(chalk.cyan('Starting emulator and running tests...'));
    // The run's ports are resolved INSIDE bootEmulator, after boot: allocation may bump them
    return this.bootEmulator(config, run);
  },

  /**
   * Open an opt-in lane, or say why it stays shut. The ONE decision point for every
   * lane: the gate answers from facts already on this machine (a credential, a CLI,
   * the environment), so a refusal costs nothing and reads as a skip. Nothing is
   * started here: the forwarding needs a port the emulator has not chosen yet.
   * @param {string} name - The `--lane=` value, one the framework declares (readTestArgs refused any other)
   * @returns {{open: boolean, code?: number, laneModule?: object, decision?: object}} The opened
   *   lane; a shut one is `open: false` with the code the run ends on, 0 for a skip
   */
  openLane(name) {
    // A declared lane's gate module is the framework's own (test-lanes.js), so a load that throws is a bug
    const laneModule = require(path.join(__dirname, 'test-lanes', `${name}.js`));
    const decision = laneModule.resolveGate({ env: envReader({ env: this.env }), hasStripeCli: !!laneModule.findStripeCli({ env: this.env }) });

    if (!decision.ok) {
      this.log(laneModule.skipLine(decision.reason));
      return { open: false, code: 0 };
    }

    this.log(chalk.cyan(`  Lane --lane=${name}: ENABLED (real external services)`));

    return { open: true, laneModule, decision };
  },

  /**
   * Bring an opened lane up against the RESOLVED emulator ports: create the Stripe
   * fixtures the brand's catalogue needs (idempotently: a rerun reuses them) and
   * start the forwarder, handing back the env the runner child needs and the stop
   * the caller owes it. No lane opened is an inert session, so every run path calls this.
   * @param {object} testConfig - The run's config, `emulatorPorts` the port map the run actually took
   * @param {{stop?: object}} [run] - The run's hearStop.
   * @returns {Promise<{ env: object, stop: function }>}
   */
  async startLane(testConfig, run = {}) {
    const { emulatorPorts } = testConfig;
    const inert = { env: {}, stop: () => {} };

    if (!this.lane) {
      return inert;
    }

    const { laneModule, decision } = this.lane;
    const stripePath = laneModule.findStripeCli({ env: this.env });

    const { fixtures, unsupported } = laneModule.planFixtures(
      testConfig.payment?.products,
      testConfig.payment?.currency,
    );

    for (const item of unsupported) {
      this.logWarning(`  Lane ${laneModule.LANE}: ${item.productId} has no Stripe fixture: ${item.reason}`);
    }

    const stripe = require('stripe')(decision.key, { apiVersion: STRIPE_API_VERSION });

    await laneModule.ensureFixtures({
      stripe: stripe,
      fixtures: fixtures,
      log: (line) => this.log(chalk.gray(`  [${laneModule.LANE}] ${line}`)),
    });

    const { stop } = await laneModule.startForwarding({
      run: run.stop,
      apiKey: decision.key,
      forwardUrl: laneModule.forwardUrl({ hostingPort: emulatorPorts.hosting, webhookKey: testConfig.webhookKey }),
      log: (line) => this.log(chalk.gray(`  [Stripe] ${line}`)),
      env: this.env,
    });

    this.log(chalk.gray(`  [${laneModule.LANE}] forwarding real test-mode webhooks to localhost:${emulatorPorts.hosting}\n`));

    return {
      env: {
        [LANE_ENV]: laneModule.LANE,
        STRIPE_CLI_PATH: stripePath,
      },
      stop: stop,
    };
  },

  /**
   * Load project configuration from config/omega.json5 and .env
   */
  loadProjectConfig(functionsDir, argv) {
    const { hasOmegaConfig, loadConfig, loadEnv, resolvedBrandHost } = require('@omega.js/config');

    // Load the .env cascade first so env vars are available
    loadEnv(functionsDir, { env: this.env });

    // Load config/omega.json5, resolved: the loader walks up to the brand
    // layer from the functions dir in a brand monorepo
    if (!hasOmegaConfig(functionsDir)) {
      this.logError('Error: Missing config/omega.json5');
      return null;
    }

    let config;
    try {
      config = loadConfig(functionsDir, 'backend', { env: this.env }).config;
    } catch (error) {
      this.logError(`Error: Could not load config/omega.json5: ${error.message}`);
      return null;
    }

    // Derive computed values (not in config file)
    const adminKey = argv.key || this.env.OMEGA_ADMIN_KEY;
    const webhookKey = argv.webhookKey || this.env.OMEGA_WEBHOOK_KEY;
    // The persona domain is the brand's HOST: one derivation, shared with the
    // seeder and the dev palette.
    const domain = resolvedBrandHost(config);

    // Validate required configuration
    if (!config.cloud?.config?.projectId) {
      this.logError('Error: Missing cloud.config.projectId in config/omega.json5');
      return null;
    }

    if (!adminKey) {
      this.logError('Error: Missing admin key');
      this.log(chalk.gray('  Set OMEGA_ADMIN_KEY in your .env file or pass --key flag'));
      return null;
    }

    if (!webhookKey) {
      this.logError('Error: Missing webhook key');
      this.log(chalk.gray('  Set OMEGA_WEBHOOK_KEY in your .env file or pass --webhook-key flag'));
      return null;
    }

    if (!config.brand?.id) {
      this.logError('Error: Missing brand.id in config/omega.json5');
      return null;
    }

    if (!domain) {
      this.logError('Error: Missing brand.url in config/omega.json5 (personas are seeded on the brand host)');
      return null;
    }

    // Pass entire config + computed values not in config file
    return {
      ...config,
      adminKey,
      webhookKey,
      domain,
    };
  },

  /**
   * Check if emulator is already running
   * @param {object} emulatorPorts - The port map this run expects.
   * @returns {Promise<boolean>}
   */
  isEmulatorRunning(emulatorPorts) {
    // Something answering on the functions port is an emulator; whose, upStack asks next
    return this.isPortInUse(emulatorPorts.functions);
  },

  /**
   * The project id the emulator listening on our ports belongs to, read from
   * the hub locator firebase-tools publishes for a running stack. Anything
   * unproven (no locator, a dead pid, two live claims) comes back null, which
   * the decision above treats as "unidentified", never as "ours".
   * @param {object} emulatorPorts - The resolved port map.
   * @returns {string|null} The running emulator's project id.
   */
  readRunningProjectId(emulatorPorts) {
    return readHubLocatorProjectId(emulatorPorts?.hub || CLASSIC_PORTS.hub);
  },

  /**
   * Ask the running emulator to roll emulator.log: write the sentinel
   * emulator.log.reset, which the emulator command polls for and answers by
   * reopening its write stream with flags 'w'. Waits up to 2s for the sentinel to
   * be consumed; an emulator not watching for it leaves it, so it is deleted and
   * the run goes on with the log not reset.
   */
  async requestEmulatorLogReset(projectDir) {
    const sentinelPath = this.getTempPath('emulator.log.reset');

    try {
      fs.writeFileSync(sentinelPath, '');
    } catch (e) {
      return; // Can't write: skip, not fatal
    }

    // Poll for the emulator to consume the sentinel (it deletes the file when done)
    const maxWaitMs = 2000;
    const pollIntervalMs = 100;
    const start = Date.now();

    while (Date.now() - start < maxWaitMs) {
      if (!fs.existsSync(sentinelPath)) {
        return; // Emulator picked it up and rolled the log
      }
      await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
    }

    // Timed out: the emulator didn't see the sentinel. Clean up so we don't leave it behind.
    try { fs.unlinkSync(sentinelPath); } catch (e) { /* ok */ }
  },

  /**
   * The package's own suite folders and files under `test/`, each opt-in lane's left out.
   * @returns {string[]} Suite paths from the package root.
   */
  ownSuitePaths() {
    const lanes = declaredLanes();
    const entries = jetpack.list(path.join(PACKAGE_ROOT, 'test'))
      .filter((name) => !lanes.includes(name))
      .map((name) => `test/${name}`);
    return suitePaths(PACKAGE_ROOT, entries);
  },

  logPorts(emulatorPorts) {
    this.log(chalk.gray(`  Hosting: http://127.0.0.1:${emulatorPorts.hosting}`));
    this.log(chalk.gray(`  Firestore: 127.0.0.1:${emulatorPorts.firestore}`));
    this.log(chalk.gray(`  Auth: 127.0.0.1:${emulatorPorts.auth}`));
    this.log(chalk.gray(`  UI: http://127.0.0.1:${emulatorPorts.ui}`));
  },

  /**
   * Boot this project's own emulator for the run; its teardown shuts it down.
   * The emulator's output lands in `emulator.log` (EmulatorCommand).
   * @param {object} config - The run's config.
   * @param {{stop?: object, handOver?: function(Function): void}} [run] - runScopes' own: the teardown is handed
   *   over before the boot, so a stop during it waits for the same cleanup.
   * @returns {Promise<{exitCode: number}|{config: object, done: function(boolean=): Promise<void>}>} The run's
   *   config on the ports the boot took, and the teardown, told whether a stop ended the run; 1 when the stack never came up.
   */
  async bootEmulator(config, { stop, handOver = () => {} } = {}) {
    if (refuseWhenToolsMissing(this.main.firebaseProjectPath, 'test', ['java', 'firebase'], { env: this.env })) {
      return { exitCode: 1 };
    }

    this.log(chalk.gray('  Starting Firebase emulator...\n'));

    // On test ports, in an env of its own: this command's goes to the suites too, and the switch is not for them
    const env = { ...this.env, OMEGA_TEST_PORTS: 'true' };
    const emulator = new EmulatorCommand(Object.create(this.main, { env: { value: env } }));
    let said = false;
    // runScopes hears the run's stop signals, and awaits this however the run ends
    const done = async (stopped) => {
      if (stopped && !said) this.log(chalk.gray('\n  Shutting down emulator...'));
      said = true;
      await emulator.takeDown();
    };
    handOver(done);

    // The ports file of another live run stays its own: the website of an end-to-end run finds its backend there,
    // while this run's suites get their ports in their environment. One of an earlier try of this start goes first.
    const publish = () => {
      clearPortsFile(config.projectDir, { env });
      return readPortsFile(config.projectDir, { env }) === null;
    };

    let started;
    try {
      started = await emulator.startEmulators({ environment: 'testing', stop, publish });
    } catch (error) {
      // The boot a stop cut short is no failure of its own
      if (!stop?.ask()) this.logError(`Emulator error: ${error.message || error}`);
      return { exitCode: 1 };
    }

    const { emulatorPorts } = started;

    this.log('');
    this.logPorts(emulatorPorts);
    return {
      config: { ...config, apiUrl: `http://127.0.0.1:${emulatorPorts.hosting}`, emulatorPorts },
      done,
    };
  },
};

module.exports = { stackMethods };
