const chalk = require('chalk').default;
const { confirm } = require('@inquirer/prompts');
const { commandOnPath } = require('@omega.js/devkit/command-path');
const { readPortHolders } = require('@omega.js/devkit/port-holders');
const { readProcessRow, readProcessTable, descendantsOf, endProcesses } = require('@omega.js/devkit/process-tree');
const { shownPath } = require('@omega.js/devkit/typed-path');
const { spawnOnPath } = require('../utils/spawn-shell');
const path = require('path');
const jetpack = require('fs-jetpack');
const ui = require('../utils/ui');
const attachLogFile = require('../utils/attach-log-file');
const Logger = require('@omega.js/devkit/logger');

// The target roots this process has already run the scaffold for.
const ENSURED_TARGETS = new Set();

/**
 * The verb a command class runs, from its class name: `EmulatorCommand` is
 * `emulator`, `MigrateRulesCommand` is `migrate-rules` (its file's name).
 * @param {BaseCommand} command - The constructed command.
 * @returns {string} The logger's module segment.
 */
function verbOf(command) {
  return command.constructor.name
    .replace(/Command$/, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .toLowerCase();
}

class BaseCommand {
  /**
   * @param {object} main - The CLI's Main instance.
   * @param {string} main.firebaseProjectPath - The target root.
   * @param {object} main.argv - The parsed flags.
   * @param {object} main.options - The argv tokens, each `true`.
   * @param {object} [main.env] - The environment the command reads, publishes its ports into and
   *   starts every program in (default: process.env).
   */
  constructor(main) {
    // Neither is enumerable: a printed command must show no env value, its own or `main`'s
    Object.defineProperty(this, 'main', { value: main });
    Object.defineProperty(this, 'env', { value: main.env || process.env });
    this.firebaseProjectPath = main.firebaseProjectPath;
    this.argv = main.argv;
    this.options = main.options;
    // Shared OMEGA-style CLI styling helpers (dividers, headers, status lines).
    // See src/cli/utils/ui.js. Use `this.ui.*` in any command for consistent output.
    this.ui = ui;
    this.logger = new Logger(verbOf(this), { env: this.env });
  }

  async execute() {
    throw new Error('Execute method must be implemented');
  }

  /**
   * Resolve a path inside the consumer project's `.temp/` directory. Used for
   * internal artifacts with no debugging value (reset sentinels, pid records);
   * a log a human reads goes to `getLogsPath()` instead. Ensures the directory
   * exists.
   * @param {string} [filename] - File name to append (omit to get the dir path).
   * @returns {string} Absolute path.
   */
  getTempPath(filename) {
    const projectDir = this.main.firebaseProjectPath;
    const tempDir = path.join(projectDir, '.temp');
    jetpack.dir(tempDir);
    return filename ? path.join(tempDir, filename) : tempDir;
  }

  /**
   * Resolve a path for a human-readable log file. @omega.js/backend-owned logs (dev.log,
   * emulator.log, production.log) live in `dist/` alongside
   * firebase-tools' own *-debug.log files so all log output is grep-able from
   * one place. Reset sentinels and other internal-only artifacts use
   * `getTempPath()` instead.
   *
   * @param {string} [filename] - File name to append (omit to get the dir path).
   * @returns {string} Absolute path.
   */
  getLogsPath(filename) {
    const projectDir = this.main.firebaseProjectPath;
    const logsDir = path.join(projectDir, 'dist');
    return filename ? path.join(logsDir, filename) : logsDir;
  }

  /**
   * Tee THIS process' stdout/stderr to `<targetRoot>/logs/<verb>.log` — the
   * cross-framework verb-log lane (#197): every framework's dev/build/test
   * writes its own run there, so an agent greps one predictable path.
   *
   * Distinct from `getLogsPath()`, which is `dist/` — where the firebase CHILD
   * processes' output lands, beside firebase-tools' own *-debug.log files.
   *
   * @param {string} verb - Log base name (`dev`, `build`, `test`).
   * @returns {string} The absolute log path.
   */
  attachVerbLog(verb) {
    const logPath = path.join(this.main.firebaseProjectPath, 'logs', `${verb}.log`);
    attachLogFile(logPath, { env: this.env });
    return logPath;
  }

  /**
   * Sweep stale @omega.js/backend-owned logs out of `dist/`. Catches `.log` files
   * from previous runs so each emulator/serve/test boot starts with a clean
   * slate. Also catches stale `.reset` sentinels in `.temp/` that a crashed
   * process may have left behind.
   *
   * Firebase-tools writes its own debug logs (firestore-debug.log,
   * database-debug.log, pubsub-debug.log, firebase-debug.log, ui-debug.log) to
   * cwd and we can't redirect them — we deliberately do NOT touch those, so
   * users can grep them after a crash.
   */
  sweepStaleLogs() {
    const logFiles = [
      'dev.log',
      'deploy.log',
      'emulator.log',
      'production.log',
    ];
    const resetSentinels = [
      'dev.log.reset',
      'emulator.log.reset',
    ];

    for (const name of logFiles) {
      try { jetpack.remove(this.getLogsPath(name)); } catch (e) { /* best-effort */ }
    }
    for (const name of resetSentinels) {
      try { jetpack.remove(this.getTempPath(name)); } catch (e) { /* best-effort */ }
    }
  }

  /**
   * The local scaffold every verb runs first (ensure-target.js), peers
   * included: its lines print gray, its warnings yellow, so a kept or
   * converged file is never silent. It runs once per target per process, so a
   * verb that ensures up front and then stages (or boots the emulator command
   * in-process) prints its nudges once.
   */
  async runEnsureTarget() {
    const { ensureTarget } = require('../utils/ensure-target');
    const projectDir = this.main.firebaseProjectPath;

    if (ENSURED_TARGETS.has(projectDir)) {
      return;
    }

    await ensureTarget({
      projectDir,
      log: (message) => this.log(chalk.gray(`  ${message}`)),
      warn: (message) => this.logWarning(`  ${message}`),
      env: this.env,
    });

    ENSURED_TARGETS.add(projectDir);
  }

  /**
   * Scaffold the target, then stage its authored tree into dist/. Every runtime
   * verb calls this before it touches dist/. Each one names its environment
   * itself, never the shell's: an exported ENVIRONMENT would stage production
   * credentials into a local boot.
   * @param {object} [options]
   * @param {string} [options.environment] - Whose `.env.<environment>` overlay
   *   dist/.env composes with; omitted (`omega build`) = envEnvironment().
   * @param {'licensed'|'keyless'} [options.licenseStatus] - The deploy lane's
   *   license verdict, staged as OMEGA_LICENSE_STATUS; no local lane passes it.
   */
  async ensureStaged({ environment, licenseStatus } = {}) {
    const { stageFunctions } = require('../utils/stage-functions');

    await this.runEnsureTarget();

    stageFunctions({
      projectDir: this.main.firebaseProjectPath,
      environment,
      licenseStatus,
      log: (message) => this.log(chalk.gray(`  ${message}`)),
      env: this.env,
    });
    this.log(chalk.gray(`  Staged ${shownPath('dist', { env: this.env })}/ from ${shownPath('src', { env: this.env })}/ (omega build${environment ? `, env: ${environment}` : ''})`));
  }

  /**
   * Watch src/ and re-stage on change — the Firebase emulator watches dist/
   * natively, so a re-stage IS the hot reload. Returns the watcher handle
   * ({ close }) for shutdown paths.
   *
   * @param {object} [options]
   * @param {string} [options.environment] - The environment every re-stage
   *   composes dist/.env for — the SAME one ensureStaged used, so a hot reload
   *   can never swap the artifact's overlay mid-run (#586).
   */
  startStageWatch({ environment } = {}) {
    const { watchAndStage } = require('../utils/stage-functions');
    return watchAndStage({
      projectDir: this.main.firebaseProjectPath,
      environment,
      log: (message) => this.log(chalk.gray(`  ${message}`)),
      env: this.env,
    });
  }

  log(...args) {
    // A spacer stays a spacer: a stamped empty line would read as a lost message
    if (args.length === 0 || (args.length === 1 && args[0] === '')) {
      console.log();
      return;
    }

    this.logger.log(...args);
  }

  /**
   * Data output (a document, raw JSON for `jq`): stdout, untagged, since a tag
   * would corrupt what the reader parses. Text lines go through `log`.
   * @param {string} text - The data, one line or a pretty block.
   */
  print(text) {
    process.stdout.write(`${text}\n`);
  }

  /**
   * A data read's answer as JSON through `print`: compact under `--raw` (one
   * line for `jq`), indented otherwise.
   * @param {*} data - The value to print.
   * @param {object} argv - The parsed flags; `raw` picks the compact form.
   */
  output(data, argv) {
    if (argv.raw) {
      this.print(JSON.stringify(data));
    } else {
      this.print(JSON.stringify(data, null, 2));
    }
  }

  logError(message) {
    this.logger.log(chalk.red(message));
  }

  logSuccess(message) {
    this.logger.log(chalk.green(message));
  }

  logWarning(message) {
    this.logger.log(chalk.yellow(message));
  }

  /**
   * Check for port conflicts and prompt to kill blocking processes
   * @param {object} emulatorPorts - Object with port numbers { functions, firestore, auth }
   * @returns {boolean} - true if we can proceed, false if user aborted
   */
  async checkAndKillBlockingProcesses(emulatorPorts) {
    const portsToCheck = Object.entries(emulatorPorts)
      .filter(([_, port]) => port)
      .map(([name, port]) => ({ name, port }));

    // Collect ALL processes on each blocked port
    const blockedPorts = [];
    for (const { name, port } of portsToCheck) {
      const processes = this.getProcessesOnPort(port);
      if (processes) {
        blockedPorts.push({ name, port, processes });
      }
    }

    if (blockedPorts.length === 0) {
      return true;
    }

    this.log(chalk.yellow('\n  The following ports are in use:'));
    for (const { name, port, processes } of blockedPorts) {
      for (const { pid, processName, command } of processes) {
        const cmdInfo = command ? ` ${command}` : '';
        this.log(chalk.gray(`    - ${name} emulator (port ${port}) - PID ${pid} (${processName})${cmdInfo}`));
      }
    }

    // Non-interactive environments (CI, agents, piped stdin) have no TTY, so inquirer
    // can't read a keypress — prompting would error or hang. Skip the prompt entirely
    // and auto-confirm the kill so unattended `mgr test` / `mgr emulator` runs proceed.
    if (!process.stdin.isTTY) {
      this.log(chalk.gray('  Non-interactive shell — auto-confirming port cleanup (Y).'));
      return this.killBlockingProcesses(blockedPorts);
    }

    // Auto-confirm (Y) after a few seconds of no input so unattended test/dev loops don't
    // hang. When the timeout fires the prompt is aborted via AbortSignal and we fall back to
    // the default (true). inquirer owns the cursor and can't live-update its own message, so
    // the countdown is shown statically in the prompt.
    const AUTO_CONFIRM_SECONDS = 5;
    let shouldKill;
    try {
      shouldKill = await confirm(
        { message: `Kill these processes to free the ports? (auto-Y in ${AUTO_CONFIRM_SECONDS}s)`, default: true },
        { signal: AbortSignal.timeout(AUTO_CONFIRM_SECONDS * 1000) },
      );
    } catch (error) {
      // Any prompt failure auto-confirms Y, so an unattended run proceeds:
      // AbortPromptError is the timeout, ExitPromptError a closed stdin (a test
      // run, an agent, any wrapper). Anything else is logged first.
      const name = error?.name || '';
      const known = name === 'AbortPromptError' || name === 'ExitPromptError';
      if (!known) {
        this.log(chalk.gray(`  Prompt unavailable (${name || 'unknown'}) — auto-confirming (Y).`));
      } else {
        this.log(chalk.gray('  No input — auto-confirming (Y).'));
      }
      shouldKill = true;
    }

    if (!shouldKill) {
      this.log(chalk.gray('\n  Aborting. Free the ports and try again.\n'));
      return false;
    }

    return this.killBlockingProcesses(blockedPorts);
  }

  /**
   * Kill every process on the given blocked ports, then wait for release.
   * @param {object[]} blockedPorts - [{ name, port, processes: [{ pid }] }]
   * @returns {Promise<boolean>} - true if all killed (or already dead), false on failure
   */
  async killBlockingProcesses(blockedPorts) {
    // Kill ALL processes on each blocked port
    for (const { name, port, processes } of blockedPorts) {
      for (const { pid } of processes) {
        try {
          process.kill(pid, 'SIGKILL');
          this.log(chalk.green(`    ✓ Killed process ${pid} on port ${port} (${name})`));
        } catch (error) {
          // ESRCH means process already dead - that's fine
          if (error.code !== 'ESRCH') {
            this.logError(`    ✗ Failed to kill process ${pid}: ${error.message}`);
            return false;
          }
        }
      }
    }

    // Wait a moment for ports to be released
    await new Promise(resolve => setTimeout(resolve, 1000));
    return true;
  }

  /**
   * Get info about ALL processes listening on a specific port
   * @param {number} port - Port number to check
   * @param {object} [options]
   * @param {string} [options.platform] - Host platform (test seam)
   * @returns {object[]|null} - Array of process info if port is in use, null otherwise
   */
  getProcessesOnPort(port, { platform = process.platform } = {}) {
    // Unix only: `lsof`/`ps` name the holder so the prompt above can offer to
    // kill it. Windows has neither and answers "nobody to name"; the real port
    // check is `isPortInUse()` below, a bind probe that works on every OS.
    if (platform === 'win32') {
      return null;
    }

    try {
      const processes = readPortHolders(port, { env: this.env }).map(pid => {
        // A process that is gone or could not be read is still named by its pid
        let line = '';
        try {
          line = readProcessRow(pid, { env: this.env })?.command || '';
        } catch (e) { /* unread */ }
        return { pid, processName: line.split(/\s+/)[0] || 'unknown', command: line.length > 100 ? `${line.slice(0, 100)}...` : line };
      });

      return processes.length > 0 ? processes : null;
    } catch (error) {
      return null;
    }
  }

  /**
   * Check if a port is in use.
   *
   * A bind probe, not an lsof read: lsof stats every mounted filesystem before
   * it answers, so on a machine with a network mount this one question cost
   * seconds at the head of every `omega test`
   * ([#332](https://github.com/Omega-JS-Stack/omega/issues/332)). The probe is
   * the same primitive the port allocator resolves with, so the answer here and
   * the answer boot acts on can no longer disagree.
   * @param {number} port - Port number to check
   * @returns {Promise<boolean>} - true if port is in use
   */
  async isPortInUse(port) {
    const { isPortFree } = require('@omega.js/config');

    return !(await isPortFree(port));
  }

  /**
   * End a background program no stop has ended, with everything under it, and wait it out.
   * @param {{child: object, closed: Promise<object>}|null} program - startProgram's answer, null for one that never started.
   */
  async endProgram(program) {
    if (!program) return;
    const { child, closed } = program;
    if (child.pid !== undefined && child.exitCode === null && child.signalCode === null) {
      await endProcesses([child.pid, ...descendantsOf(readProcessTable({ env: this.env }), child.pid)]);
    }
    // One that could not be started has said so where it was started
    await closed.catch(() => {});
  }

  /**
   * Start Stripe CLI webhook forwarding in the background
   * Forwards Stripe test webhooks to the local server
   * Gracefully skips if stripe CLI or STRIPE_SECRET_KEY is missing
   * @param {number} [forwardPort] - The port that speaks plain http to /omega/**
   *   (serve passes internal-under-https/public-otherwise; the emulator passes
   *   its resolved hosting port). Absent → a live sibling's ports file →
   *   firebase.json → classic 5002. (N7)
   * @param {{stop?: object}} [options] - The command's hearStop
   * @returns {{child: object, closed: Promise<object>}|null} - startProgram's answer, or null if skipped
   */
  startStripeWebhookForwarding(forwardPort, { stop } = {}) {
    const projectDir = this.main.firebaseProjectPath;
    const functionsDir = path.join(projectDir, 'dist');

    // Quit early here because its not supported yet
    this.log(chalk.gray('  (Stripe webhook forwarding is currently disabled - coming soon!)\n'));
    return null;

    // Load the .env cascade so STRIPE_SECRET_KEY and OMEGA_WEBHOOK_KEY are available
    require('@omega.js/config').loadEnv(functionsDir, { env: this.env });

    // Check for Stripe secret key
    if (!this.env.STRIPE_SECRET_KEY) {
      this.log(chalk.gray('  (Stripe webhook forwarding disabled - STRIPE_SECRET_KEY not set in .env)\n'));
      return null;
    }

    // Check for OMEGA Backend webhook key
    if (!this.env.OMEGA_WEBHOOK_KEY) {
      this.log(chalk.gray('  (Stripe webhook forwarding disabled - OMEGA_WEBHOOK_KEY not set in .env)\n'));
      return null;
    }

    // Is the stripe CLI installed? Existence only — the spawn below names it
    // bare and lets the host resolve it (on Windows the probe answers a shim
    // Node cannot execute).
    if (!commandOnPath('stripe', { env: this.env })) {
      this.log(chalk.gray('  (Stripe webhook forwarding disabled - install Stripe CLI: https://stripe.com/docs/stripe-cli)\n'));
      return null;
    }

    // Resolve the plain-http target (N7): explicit from the caller, else a
    // live sibling's published map, else firebase.json, else classic 5002.
    const { readPortsFile } = require('@omega.js/config');
    const { loadEmulatorPorts } = require('./setup-tests/emulator-config.js');
    const hostingPort = forwardPort
      || readPortsFile(projectDir)?.hosting
      || loadEmulatorPorts(projectDir).hosting;

    const forwardUrl = `http://localhost:${hostingPort}/omega/payments/webhook?provider=stripe&key=${this.env.OMEGA_WEBHOOK_KEY}`;

    this.log(chalk.gray(`  Stripe webhook forwarding -> localhost:${hostingPort}\n`));

    const forwarding = spawnOnPath('stripe', [
      'listen',
      '--forward-to', forwardUrl,
      '--api-key', this.env.STRIPE_SECRET_KEY,
    ], {
      env: this.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      ownGroup: true,
      stop,
    });

    // Prefix output with [Stripe]
    const prefixStream = (stream) => {
      stream.on('data', (data) => {
        const lines = data.toString().split('\n').filter(l => l.trim());
        for (const line of lines) {
          console.log(chalk.gray(`  [Stripe] ${line}`));
        }
      });
    };

    prefixStream(forwarding.child.stdout);
    prefixStream(forwarding.child.stderr);

    forwarding.closed.then(({ code, stopped }) => {
      if (code !== 0 && stopped === null) this.log(chalk.yellow(`  [Stripe] Exited with code ${code}`));
    }, (error) => this.log(chalk.yellow(`  [Stripe] Error: ${error.message}`)));

    return forwarding;
  }
}

module.exports = BaseCommand;
