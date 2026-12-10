/**
 * `omega test [paths] [--filter=<text>]` in a backend target: check and stage
 * the target, check the paths against the suites before anything boots, boot
 * or adopt the emulator, seed it and run each `test/_init.js` setup once, then
 * start the kit's runner one suite at a time and exit with its code. The run's
 * facts reach each suite through `emulator()`. In the package itself the run is
 * its own suites against the sandbox brand's backend target.
 */
const BaseCommand = require('./base-command');
const path = require('path');
const fs = require('fs');
const chalk = require('chalk').default;
const jetpack = require('fs-jetpack');
const { loadEmulatorPorts } = require('./setup-tests/emulator-config');
const { readPortsFile, CLASSIC_PORTS } = require('@omega.js/config');
const { setEnvironment } = require('@omega.js/config/environment');
const { ENV_FILE } = require('@omega.js/devkit/env-file');
const { writeJson } = require('@omega.js/devkit/write-json');
const { makeTempDir } = require('@omega.js/devkit/temp-dir');
const { runKit, kitArgs, suitePaths, carriedPaths } = require('@omega.js/devkit/test/run-kit');
const { InitHookError } = require('@omega.js/devkit/test/init-hooks');
const { unknownLane } = require('@omega.js/devkit/test/unknown-lane');
const { exitFlushed } = require('@omega.js/devkit/test/exit');
const { startExtendedMode } = require('@omega.js/devkit/test/extended-mode-warning');
const { writeTestMode, captureSyncedEnv } = require('../../test/utils/test-mode-file');
const { EXTENDED_MODE_LINES } = require('../../test/extended-mode-lines.js');
const { RUN_FACTS_ENV, writeRunFacts } = require('@omega.js/devkit/test/run-facts');
const { declaredLanes, LANE_ENV } = require('../../utils/test-lanes.js');
const { runEnv, prepareRun, PreflightError } = require('../utils/test-run.js');
const { decideEmulatorAdoption, readHubLocatorProjectId } = require('../utils/emulator-adoption.js');
const EmulatorCommand = require('./emulator');
const { isCustomProject, refuseWhenToolsMissing } = require('../utils/project-type');
const { runTargetChecks } = require('../utils/target-checks');
const { STOP_SIGNALS } = require('@omega.js/devkit/stop-signals');
const { fixtureScratchHome } = require('@omega.js/devkit/test/scratch-home');

// The bundled fixture's test-only admin keys and uuid namespace: the harness's
// own values, never config keys.
const FIXTURE_ENV = {
  OMEGA_ADMIN_KEY: 'fixture-admin-key',
  OMEGA_WEBHOOK_KEY: 'fixture-webhook-key',
  OMEGA_NAMESPACE: '00000000-0000-0000-0000-000000000000',
};

// The package root (src/cli/commands or dist/cli/commands, three up): its `test/` holds its own suites.
const BACKEND_ROOT = path.resolve(__dirname, '..', '..', '..');
const BUNDLED_FIXTURE = path.resolve(__dirname, '..', '..', 'test', 'fixtures', 'firebase-project');
// The project the package's own suites run against, in the monorepo.
const SANDBOX_TARGET = path.resolve(BACKEND_ROOT, '..', '..', 'brands', 'sandbox-brand', 'targets', 'backend');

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

    const { paths, filter, refused, exitCode } = kitArgs(argv);
    if (refused !== null) {
      this.logError(refused);
      return exitCode;
    }

    // The verb, its setups and every suite read `testing`; the emulator child is booted for it too
    setEnvironment('testing');

    // Tee THIS process to <targetRoot>/logs/test.log: the setup lines, the port
    // summary, the emulator boot, and the runner, whose output flows through this process's streams.
    this.attachVerbLog('test');

    // Set before the test-mode file is written below, so the running emulator follows it too
    if (argv.extended) startExtendedMode((line) => this.logWarning(line), EXTENDED_MODE_LINES);

    // In the package itself: its own suites, against the sandbox brand's backend target
    const isSelfTest = this.setupSelfTest();
    if (isSelfTest && !jetpack.exists(self.firebaseProjectPath)) {
      this.logError(`The self-test's project is not at ${self.firebaseProjectPath}: set OMEGA_TEST_BOOT_PROJECT to a backend target`);
      return 1;
    }

    // A lane's suites are the framework's, so a lane run starts the runner in the package too
    const kitRoot = isSelfTest || argv.lane ? BACKEND_ROOT : self.firebaseProjectPath;
    // The kit takes no path outside the folder it starts in, so a target suite cannot ride a lane run
    if (argv.lane && !isSelfTest) {
      const own = this.targetSuitePaths(paths);
      if (own.length > 0) {
        this.logError(`A --lane=${argv.lane} run starts in @omega.js/backend and takes none of the target's suites: run ${own.join(' ')} in its own omega test`);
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

    const carried = carriedPaths(kitRoot, paths, (line) => this.log(line));
    if (carried.exitCode !== null) return carried.exitCode;
    const kitPaths = carried.paths;

    // functions/ is staged output (src/dist pillar): stage fresh so the run
    // reads current src + composed config, the adopt path included.
    await this.ensureStaged({ environment: 'testing' });

    // Determine the project directory
    const projectDir = self.firebaseProjectPath;
    const functionsDir = path.join(projectDir, 'dist');

    // Pre-flight: write the allowlisted env subset to a shared state file
    // (`<projectDir>/.temp/test-mode.json`). The running emulator watches this
    // file and mutates its own `process.env` to match, eliminating the need
    // to coordinate env vars across both terminals. The test command is the
    // authoritative writer — whatever you pass here becomes the live mode
    // within ~50ms.
    //
    // Allowlist lives in src/test/utils/test-mode-file.js (SYNCED_ENV_KEYS).
    // Today: just TEST_EXTENDED_MODE. Add more keys there to make them
    // live-syncable.
    {
      const envSubset = captureSyncedEnv(process.env);
      writeTestMode(projectDir, envSubset);
      const extended = !!process.env.TEST_EXTENDED_MODE;
      this.log(chalk.gray(`  Test mode: ${extended ? 'extended (real external APIs)' : 'normal (external APIs skipped)'}`));
    }

    // N7: a RUNNING emulator's published port map wins — it may have bumped
    // off the firebase.json values (second-brand boot). No live map →
    // firebase.json/classic (and the auto-start path re-resolves after boot).
    let emulatorPorts = loadEmulatorPorts(projectDir);
    const publishedPorts = readPortsFile(projectDir);
    if (publishedPorts) {
      emulatorPorts = { ...emulatorPorts, ...publishedPorts };
    }

    // Load project configuration
    const projectConfig = this.loadProjectConfig(functionsDir, argv);
    if (!projectConfig) {
      // A config-validation abort fails the run: a bare return would read as a
      // green run to any script chaining on the exit code.
      return 1;
    }

    // A lane is off by default, its gate refusing in one line and a clean exit (a skip).
    // A lane run is its lane's suites beside any typed paths; a bare self-test is every own suite.
    const run = { root: kitRoot, paths: kitPaths, filter };
    if (argv.lane) {
      const gate = this.openLane(argv.lane);

      if (!gate.open) {
        return gate.code;
      }

      this.lane = gate;
      run.paths = [...kitPaths, `test/${gate.laneModule.LANE}`];
    } else if (isSelfTest && paths.length === 0) {
      run.paths = this.ownSuitePaths();
    }

    // Every request goes to the hosting URL, whose rewrites reach omega_api
    const testConfig = {
      ...projectConfig,
      apiUrl: `http://127.0.0.1:${emulatorPorts.hosting}`,
      projectDir,
      emulatorPorts,
      custom: isCustomProject(projectDir),
    };

    // A custom-server backend has no emulator to boot: the suites run straight
    // away, and one that needs the emulator fails on its own
    if (testConfig.custom) {
      this.log(chalk.cyan('Custom-server backend: running the suites with no emulator'));
      return this.runWithLane(testConfig, run);
    }

    // Adopt the running emulator only when it PROVES it is ours — a listener on
    // the functions port is not evidence of ownership
    // ([#258](https://github.com/Omega-JS-Stack/omega/issues/258)).
    const portInUse = await this.isEmulatorRunning(emulatorPorts);
    const adoption = decideEmulatorAdoption({
      portInUse: portInUse,
      ownsPortsFile: !!publishedPorts && publishedPorts.functions === emulatorPorts.functions,
      runningProjectId: portInUse ? this.readRunningProjectId(emulatorPorts) : null,
      expectedProjectId: projectConfig.cloud?.config?.projectId || null,
    });

    if (adoption.adopt) {
      this.log(chalk.cyan('Running tests against EXISTING emulator'));

      // A clean emulator.log for this run, when the running emulator watches for the ask
      await this.requestEmulatorLogReset(projectDir);

      this.logPorts(emulatorPorts);
      return this.runWithLane(testConfig, run);
    }

    if (adoption.reason === 'project-mismatch') {
      this.log(chalk.yellow(`  Port ${emulatorPorts.functions} belongs to project "${adoption.runningProjectId}", not "${projectConfig.cloud?.config?.projectId}": booting this project's own emulator on free ports.`));
    } else if (adoption.reason === 'unidentified') {
      this.log(chalk.yellow(`  Port ${emulatorPorts.functions} is in use by a listener that does not identify itself: booting this project's own emulator on free ports.`));
    }

    this.log(chalk.cyan('Starting emulator and running tests...'));
    // The run's ports are resolved INSIDE runEmulatorTests, after boot: allocation may bump them
    return this.runEmulatorTests(testConfig, run);
  }

  /**
   * Open an opt-in lane, or say why it stays shut
   *
   * The ONE decision point for every lane: the gate answers from facts already
   * on this machine (a credential, a CLI, the environment), so a refusal costs
   * nothing and reads as a skip. Nothing is started here — the forwarding needs
   * a port the emulator has not chosen yet.
   *
   * @param {string} name - The `--lane=` value
   * @returns {{open: boolean, code?: number, laneModule?: object, decision?: object}} The opened
   *   lane; a shut one is `open: false` (a skip), with `code: 1` for an unknown lane
   */
  openLane(name) {
    const lanes = declaredLanes();
    if (!lanes.includes(name)) {
      this.logError(unknownLane(name, lanes));
      return { open: false, code: 1 };
    }

    // A declared lane's gate module is the framework's own (test-lanes.js), so a load that throws is a bug
    const laneModule = require(path.join(__dirname, 'test-lanes', `${name}.js`));
    const decision = laneModule.resolveGate({ env: laneModule.env, hasStripeCli: !!laneModule.findStripeCli() });

    if (!decision.ok) {
      this.log(laneModule.skipLine(decision.reason));
      return { open: false };
    }

    this.log(chalk.cyan(`  Lane --lane=${name}: ENABLED (real external services)`));

    return { open: true, laneModule, decision };
  }

  /**
   * Run the suites with an opened lane up around them: started against the
   * run's RESOLVED ports, stopped in the finally, so a failed run never leaves
   * a `stripe listen` behind holding the terminal. Every run path ends here.
   * @param {object} config - The run's config, its ports the resolved ones.
   * @param {{root: string, paths: string[], filter: string|null}} run - Where the runner starts, on what.
   * @returns {Promise<number>} The runner's exit code (runSuites).
   */
  async runWithLane(config, run) {
    const laneSession = await this.startLane(config);

    try {
      return await this.runSuites(config, run, laneSession.env);
    } finally {
      laneSession.stop();
    }
  }

  /**
   * Bring an opened lane up against the RESOLVED emulator ports
   *
   * Creates the Stripe fixtures the brand's catalogue needs (idempotently: a
   * rerun reuses them) and starts the forwarder, handing back the env the runner
   * child needs and the stop the caller owes it. No lane opened = an inert
   * session, so every run path calls this unconditionally.
   *
   * @param {object} testConfig - The run's config, `emulatorPorts` the port map the run actually took
   * @returns {Promise<{ env: object, stop: function }>}
   */
  async startLane(testConfig) {
    const { emulatorPorts } = testConfig;
    const inert = { env: {}, stop: () => {} };

    if (!this.lane) {
      return inert;
    }

    const { laneModule, decision } = this.lane;
    const stripePath = laneModule.findStripeCli();

    const { fixtures, unsupported } = laneModule.planFixtures(
      testConfig.payment?.products,
      testConfig.payment?.currency,
    );

    for (const item of unsupported) {
      this.logWarning(`  Lane ${laneModule.LANE}: ${item.productId} has no Stripe fixture — ${item.reason}`);
    }

    const stripe = require('stripe')(decision.key);

    await laneModule.ensureFixtures({
      stripe: stripe,
      fixtures: fixtures,
      log: (line) => this.log(chalk.gray(`  [${laneModule.LANE}] ${line}`)),
    });

    const { stop } = await laneModule.startForwarding({
      apiKey: decision.key,
      forwardUrl: laneModule.forwardUrl({ hostingPort: emulatorPorts.hosting, webhookKey: testConfig.webhookKey }),
      log: (line) => this.log(chalk.gray(`  [Stripe] ${line}`)),
    });

    this.log(chalk.gray(`  [${laneModule.LANE}] forwarding real test-mode webhooks to localhost:${emulatorPorts.hosting}\n`));

    return {
      env: {
        [LANE_ENV]: laneModule.LANE,
        STRIPE_CLI_PATH: stripePath,
      },
      stop: stop,
    };
  }

  /**
   * Load project configuration from config/omega.json5 and .env
   */
  loadProjectConfig(functionsDir, argv) {
    const { hasOmegaConfig, loadConfig, loadEnv, resolvedBrandHost } = require('@omega.js/config');

    // Load the .env cascade first so env vars are available
    loadEnv(functionsDir);

    // Load config/omega.json5 (resolved — the loader walks up to the brand
    // layer from the functions dir in a brand monorepo)
    if (!hasOmegaConfig(functionsDir)) {
      this.logError('Error: Missing config/omega.json5');
      return null;
    }

    let config;
    try {
      config = loadConfig(functionsDir, 'backend').config;
    } catch (error) {
      this.logError(`Error: Could not load config/omega.json5: ${error.message}`);
      return null;
    }

    // Derive computed values (not in config file)
    const adminKey = argv.key || process.env.OMEGA_ADMIN_KEY;
    const webhookKey = argv.webhookKey || process.env.OMEGA_WEBHOOK_KEY;
    // The persona domain is the brand's HOST — one derivation, shared with the
    // seeder and the dev palette
    // ([#708](https://github.com/Omega-JS-Stack/omega/issues/708)).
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
  }

  /**
   * Framework self-test detection.
   *
   * When `npx omega test` runs from a directory that is NOT a Firebase project
   * (no firebase.json) AND is the @omega.js/backend package (or OMEGA_TEST_BOOT_PROJECT
   * is set), point the run at the sandbox brand's backend target, or the
   * project OMEGA_TEST_BOOT_PROJECT names. The bundled fixture, named so, is
   * wired up first (wireBundledFixture). Returns true on a self-test.
   */
  setupSelfTest() {
    const self = this.main;

    // Normal consumer run: cwd is already a Firebase project. Nothing to do.
    if (jetpack.exists(path.join(self.firebaseProjectPath, 'firebase.json'))) {
      return false;
    }

    // Self-test if OMEGA_TEST_BOOT_PROJECT is set, or cwd is the @omega.js/backend package.
    let isSelfTest = !!process.env.OMEGA_TEST_BOOT_PROJECT;
    if (!isSelfTest) {
      try {
        isSelfTest = require(path.join(process.cwd(), 'package.json')).name === '@omega.js/backend';
      } catch (_) { /* no package.json: not a self-test */ }
    }
    if (!isSelfTest) {
      return false;
    }

    const project = process.env.OMEGA_TEST_BOOT_PROJECT
      ? path.resolve(process.env.OMEGA_TEST_BOOT_PROJECT)
      : SANDBOX_TARGET;

    fixtureScratchHome(project, BUNDLED_FIXTURE);

    process.env.OMEGA_TEST_BOOT_PROJECT = project;
    self.firebaseProjectPath = project;
    this.log(chalk.cyan(`  Self-test: the package's suites against ${project}`));

    if (project === BUNDLED_FIXTURE) {
      this.wireBundledFixture(project);
    }
    return true;
  }

  /**
   * Make the bundled fixture bootable: its test-only keys, a throwaway service
   * account and `.env`, its rules source, and the local framework + firebase
   * deps linked in so the emulator's function workers resolve them.
   * @param {string} fixture - The bundled fixture's root.
   */
  wireBundledFixture(fixture) {
    // The test HTTP client and the emulated functions (which inherit this
    // process env) share the fixture's test-only keys; a shell value wins.
    for (const [name, value] of Object.entries(FIXTURE_ENV)) process.env[name] = process.env[name] || value;

    // Anonymous HMAC unsubscribe tests sign links with this shared secret; the
    // emulated functions inherit it from this process env (same mechanism as the
    // webhook key above). Test-only value — production sets its own env var.
    process.env.UNSUBSCRIBE_HMAC_KEY = process.env.UNSUBSCRIBE_HMAC_KEY || '_test-unsubscribe-hmac-key';

    this.ensureFixtureServiceAccount(fixture);
    this.ensureFixtureEnv(fixture);
    this.ensureFixtureRules(fixture);
    this.linkFixtureDeps(fixture);
  }

  /**
   * Write a throwaway service-account.json into the fixture so firebase-admin's
   * `cert()` can parse it. @omega.js/backend's manager uses the cert path when
   * GOOGLE_APPLICATION_CREDENTIALS is unset (as in the functions emulator). The
   * key is a freshly-generated RSA key — emulator-only, never authenticates
   * against Google (the project is a `demo-` project), so it is generated at
   * runtime and gitignored, never committed. Written to the TARGET ROOT (the
   * authored home under the src/dist pillar) — the stage step carries it into
   * functions/.
   */
  ensureFixtureServiceAccount(fixture) {
    const crypto = require('crypto');
    const saPath = path.join(fixture, 'service-account.json');
    const projectId = 'demo-omega-backend';
    const { privateKey } = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' },
    });
    const serviceAccount = {
      type: 'service_account',
      project_id: projectId,
      private_key_id: '0'.repeat(40),
      private_key: privateKey,
      client_email: `fixture@${projectId}.iam.gserviceaccount.com`,
      client_id: '0'.repeat(21),
      auth_uri: 'https://accounts.google.com/o/oauth2/auth',
      token_uri: 'https://oauth2.googleapis.com/token',
      auth_provider_x509_cert_url: 'https://www.googleapis.com/oauth2/v1/certs',
      client_x509_cert_url: `https://www.googleapis.com/robot/v1/metadata/x509/fixture%40${projectId}.iam.gserviceaccount.com`,
    };
    try {
      writeJson(saPath, serviceAccount);
    } catch (e) {
      this.logWarning(`Could not write fixture service-account.json: ${e.message}`);
    }
  }

  /**
   * Seed the fixture's `.env` with every key the env schema marks REQUIRED
   * ([#581](https://github.com/Omega-JS-Stack/omega/issues/581)). The fixture
   * carries a consumer `config/omega.json5`, so it IS a brand's backend to the
   * boot guard — and firebase-tools analyzes function definitions in its own
   * child process, which never saw the values injected into this one above, so
   * `omega.initialize()` threw before a single function loaded.
   *
   * Values come from the SAME resolution the injection above does (the fixture
   * config's `omega.*` keys, the shared unsubscribe secret), so the server and
   * the test client authenticate with one value; a key the schema marks
   * required LATER gets an obvious dummy, so the fixture can never fall behind
   * the schema again. Existing lines are never touched — a fixture edit
   * survives the run that reads it. Written to the TARGET ROOT (the authored
   * home under the src/dist pillar); the stage step carries it into functions/.
   * Emulator-only values, gitignored like the service account, never committed.
   */
  ensureFixtureEnv(fixture) {
    const { baseMissingKeys, serializeEnv, assertEnvReadsBack } = require('@omega.js/config');
    const envPath = path.join(fixture, ENV_FILE);
    const existing = jetpack.exists(envPath) ? jetpack.read(envPath) : '';
    const present = require('dotenv').parse(existing);

    const values = Object.fromEntries(baseMissingKeys(present, { target: 'backend', verb: 'start' })
      .map(({ key }) => [key, process.env[key] || `fixture-${key.toLowerCase().replace(/_/g, '-')}`]));

    if (Object.keys(values).length === 0) {
      return;
    }

    // An empty file gets the header; the whole file is judged by dotenv before the write
    const content = `${existing || '# @omega.js/backend self-test fixture: emulator-only values, seeded per run.\n'}${existing && !existing.endsWith('\n') ? '\n' : ''}${serializeEnv(values)}`;
    assertEnvReadsBack(content, values);
    try {
      jetpack.write(envPath, content);
    } catch (e) {
      this.logWarning(`Could not write fixture .env: ${e.message}`);
    }
  }

  /**
   * Seed the fixture's BRAND rules source — the same seed the scaffold ships
   * to a consumer. The framework half is no longer
   * copied anywhere: the stage below compiles it in
   * ([#255](https://github.com/Omega-JS-Stack/omega/issues/255)), so the rules
   * suite exercises the real compiled artifact, exactly what a consumer
   * deploys. Runtime-derived and gitignored like the service account, and
   * never clobbered — a fixture edit survives the run that reads it.
   */
  ensureFixtureRules(fixture) {
    const { ensureBrandRulesSource } = require('../utils/compile-rules');
    ensureBrandRulesSource({ projectDir: fixture });
  }

  /**
   * Symlink the local framework + firebase deps into the fixture's TARGET-ROOT
   * node_modules so the emulator's function workers can resolve them — Node
   * resolution walks up from the staged functions/ tree (which carries no
   * node_modules of its own under the src/dist pillar). Mirrors what
   * `npx omega install dev` does in a real consumer, but for the fixture and
   * without an npm install (firebase-admin/firebase-functions come from
   * @omega.js/backend's own node_modules; @omega.js/backend points at the repo root).
   */
  linkFixtureDeps(fixture) {
    const fnNodeModules = path.join(fixture, 'node_modules');
    jetpack.dir(fnNodeModules);

    const frameworkRoot = path.resolve(__dirname, '..', '..', '..'); // src/cli/commands -> repo root
    const links = {
      '@omega.js/backend': frameworkRoot,
      'firebase-admin': path.join(frameworkRoot, 'node_modules', 'firebase-admin'),
      'firebase-functions': path.join(frameworkRoot, 'node_modules', 'firebase-functions'),
    };

    for (const [name, target] of Object.entries(links)) {
      const linkPath = path.join(fnNodeModules, name);
      try { fs.rmSync(linkPath, { recursive: true, force: true }); } catch (_) { /* nothing to remove */ }
      try {
        // The link's PARENT, not just node_modules — a scoped name like
        // @omega.js/backend needs its node_modules/@omega.js dir to exist first
        fs.mkdirSync(path.dirname(linkPath), { recursive: true });
        fs.symlinkSync(target, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
      } catch (e) {
        this.logWarning(`Could not link ${name} into fixture: ${e.message}`);
      }
    }
  }

  /**
   * Check if emulator is already running
   * @param {object} emulatorPorts - The port map this run expects.
   * @returns {Promise<boolean>}
   */
  isEmulatorRunning(emulatorPorts) {
    // Check if functions emulator port is in use
    // If it is, assume emulator is running
    return this.isPortInUse(emulatorPorts.functions);
  }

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
  }

  /**
   * Signal the running emulator process to roll emulator.log.
   *
   * Mechanism: write a sentinel file at emulator.log.reset. The emulator command
   * (src/cli/commands/emulator.js) polls for it and, on detection, closes its
   * current write stream and reopens with flags: 'w' (truncating cleanly from its
   * own perspective — avoids the sparse-file problem caused by external truncation).
   *
   * Waits up to 2s for the sentinel to be consumed. If it's still there after 2s
   * the emulator isn't watching (probably running an older @omega.js/backend or started outside
   * `npx omega emulator`); we delete the sentinel and proceed — tests still run, the
   * log just won't be reset for this run.
   */
  async requestEmulatorLogReset(projectDir) {
    const sentinelPath = this.getTempPath('emulator.log.reset');

    try {
      fs.writeFileSync(sentinelPath, '');
    } catch (e) {
      return; // Can't write — skip, not fatal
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

    // Timed out — emulator didn't see the sentinel. Clean up so we don't leave it behind.
    try { fs.unlinkSync(sentinelPath); } catch (e) { /* ok */ }
  }

  /**
   * The package's own suite folders and files under `test/`, each opt-in lane's left out.
   * @returns {string[]} Suite paths from the package root.
   */
  ownSuitePaths() {
    const lanes = declaredLanes();
    const entries = jetpack.list(path.join(BACKEND_ROOT, 'test'))
      .filter((name) => !lanes.includes(name))
      .map((name) => `test/${name}`);
    return suitePaths(BACKEND_ROOT, entries);
  }

  /**
   * The typed paths that name a suite of the target's own, by the kit's walk.
   * @param {string[]} typed - The paths as typed, from the cwd.
   * @returns {string[]} Those paths, from the target root.
   */
  targetSuitePaths(typed) {
    const root = this.main.firebaseProjectPath;
    return suitePaths(root, typed.map((each) => path.relative(root, path.resolve(each)) || '.'));
  }

  logPorts(emulatorPorts) {
    this.log(chalk.gray(`  Hosting: http://127.0.0.1:${emulatorPorts.hosting}`));
    this.log(chalk.gray(`  Firestore: 127.0.0.1:${emulatorPorts.firestore}`));
    this.log(chalk.gray(`  Auth: 127.0.0.1:${emulatorPorts.auth}`));
    this.log(chalk.gray(`  UI: http://127.0.0.1:${emulatorPorts.ui}`));
  }

  /**
   * Run the suites against a stack that is up (or, on a custom backend, none):
   * check and seed it once and run the setups in this process, write the run's
   * facts, then start the kit's runner one suite at a time.
   * @param {object} config - The run's config, its ports the resolved ones.
   * @param {{root: string, paths: string[], filter: string|null}} run - Where the runner starts, on what.
   * @param {object} [laneEnv] - What an opened lane brought up.
   * @returns {Promise<number>} The runner's exit code; 1 on a failed check or a broken hook.
   */
  async runSuites(config, run, laneEnv = {}) {
    const env = runEnv(config, laneEnv);
    // firebase-admin and the runner host in this process read the stack's hosts from its env
    Object.assign(process.env, env);

    let seeded;
    try {
      seeded = await prepareRun(config);
    } catch (error) {
      if (!(error instanceof PreflightError) && !(error instanceof InitHookError)) throw error;
      this.logError(error.message);
      return 1;
    }

    const scratch = makeTempDir('omega-test-run-');
    try {
      const facts = writeRunFacts(scratch.path(), { config, ...seeded });
      return await runKit({ cwd: run.root, paths: run.paths, filter: run.filter, pool: POOL, env: { ...env, [RUN_FACTS_ENV]: facts } });
    } finally {
      scratch.remove();
    }
  }

  /**
   * Boot this project's own emulator, run the suites against it, and shut it down.
   * The emulator's output lands in `emulator.log` (EmulatorCommand).
   * @param {object} config - The run's config.
   * @param {{root: string, paths: string[], filter: string|null}} run - Where the runner starts, on what.
   * @returns {Promise<number>} The runner's exit code; 1 when the stack never came up.
   */
  async runEmulatorTests(config, run) {
    if (refuseWhenToolsMissing(this.main.firebaseProjectPath, 'test', ['java', 'firebase'])) {
      return 1;
    }

    this.log(chalk.gray('  Starting Firebase emulator...\n'));

    let started;
    try {
      started = await new EmulatorCommand(this.main).startEmulators({ environment: 'testing' });
    } catch (error) {
      this.logError(`Emulator error: ${error.message || error}`);
      return 1;
    }

    const { shutdown, exitPromise, emulatorPorts } = started;

    // ONE handler, three signals: this run owns the stack it booted, so every way
    // it is asked to stop takes the same teardown, once. The runner ends through
    // runKit, which hears the same signals; a second signal mid-teardown is ignored.
    let stopping = false;
    const onStopSignal = async () => {
      if (stopping) return;
      stopping = true;
      this.log(chalk.gray('\n  Shutting down emulator...'));
      await shutdown();
      process.exit(130);
    };
    STOP_SIGNALS.forEach((signal) => process.on(signal, onStopSignal));

    try {
      this.log('');
      this.logPorts(emulatorPorts);
      return await this.runWithLane({ ...config, apiUrl: `http://127.0.0.1:${emulatorPorts.hosting}`, emulatorPorts }, run);
    } finally {
      // A stop signal owns the teardown and the exit from the moment it arrives:
      // tearing down here too would signal the stack out from under it.
      if (stopping) {
        await new Promise(() => {});
      }

      STOP_SIGNALS.forEach((signal) => process.removeListener(signal, onStopSignal));
      await shutdown();
      await exitPromise;
    }
  }
}


module.exports = TestCommand;
