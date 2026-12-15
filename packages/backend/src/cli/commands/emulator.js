const BaseCommand = require('./base-command');
const path = require('path');
const fs = require('fs');
const { spawnShell } = require('../utils/spawn-shell');
const chalk = require('chalk').default;
const jetpack = require('fs-jetpack');
const JSON5 = require('json5');
const WatchCommand = require('./watch');
const { loadEmulatorPorts } = require('./setup-tests/emulator-config');
const { resolvePorts, writePortsFile, clearPortsFile, portsToEnv, isPortFree, CLASSIC_PORTS } = require('@omega.js/config');
const { EXTENDED_MODE_WARNING } = require('../../test/extended-mode-lines.js');
const { writeTestMode, captureSyncedEnv } = require('../../test/utils/test-mode-file');
const { seedProject } = require('../../test/seed.js');
const { createChildLog } = require('../utils/attach-log-file');
const { refuseWhenCustom, refuseWhenToolsMissing } = require('../utils/project-type');
const { pointAtEmulator } = require('../../test/emulator-admin.js');
const { EMULATED_SERVICES } = require('../utils/emulator-hosts.js');
const { stackEnv } = require('../utils/stack-env.js');
const { endStack } = require('../utils/stack-processes.js');
const emulatorOrphans = require('./emulator-orphans');
const { addressInUsePort, crashReader, bootPastLostPort, tagLostPort } = require('./emulator-lost-port');
const { writeJson } = require('@omega.js/devkit/write-json');
const { readPortHolders } = require('@omega.js/devkit/port-holders');
const { signalExitCode, hearStop } = require('@omega.js/devkit/stop-signals');
const { settlesWithin } = require('@omega.js/devkit/settles-within');
const { escapeRegex } = require('@omega.js/devkit/escape-regex');
// STOP_GRACE_MS is the orphan sweep's grace too, so both grant SIGTERM the same wait.
const { readProcessTable, readProcessRow, descendantsOf, endProcesses, STOP_GRACE_MS } = require('@omega.js/devkit/process-tree');

// What `omega emulator`, `omega dev` and `omega test` all boot: the two that serve the brand's
// code, and every data service its clients are pointed at. No `--ui` flag: `emulators:start` reads
// firebase.json's `emulators.ui.enabled`, and that flag only exists on `:exec`.
const EMULATOR_FLAGS = `--only ${['functions', 'hosting', ...EMULATED_SERVICES].join(',')}`;

// The pid record this run writes when its stack is up — the sweep's primary
// ownership proof ([#274](https://github.com/Omega-JS-Stack/omega/issues/274)).
const PID_RECORD_FILE = 'emulator-pids.json';

// How long a recorded pid stays evidence. A recorded pid is a kill order the
// sweep acts on without further proof, and the OS hands pids out again: past
// this bound the number may name somebody else's process.
const PID_RECORD_MAX_AGE_MS = 12 * 60 * 60 * 1000;

// A command line that belongs to emulator machinery. Deliberately broad: it
// only ever narrows a candidate that ALREADY named this project id.
const EMULATOR_COMMAND = /emulator|firebase/i;

/**
 * Does this command line name the given project as an ARGUMENT?
 *
 * Substring matching would be wrong twice over: `demo-x` appears inside
 * `demo-x-staging` (a different project), and a repo path containing the brand
 * name is not a project id at all. Only `--project <id>` / `--project_id <id>`
 * (space or `=`) counts — the form the firestore emulator actually publishes.
 * @param {string} command - Full command line from ps.
 * @param {string} projectId - The project id to look for.
 * @returns {boolean}
 */
function commandNamesProject(command, projectId) {
  return new RegExp(`--project(?:_id)?[= ]${escapeRegex(projectId)}(?:\\s|$)`).test(command);
}

/**
 * The project a command line names as an argument, or null when it names none.
 *
 * Same argument form as commandNamesProject(), read the other way round: not
 * "is it this project" but "which project does it say it is". A jar that names
 * one is self-identifying evidence that outranks a recorded pid number.
 * @param {string} command - Full command line from ps.
 * @returns {string|null}
 */
function commandProjectId(command) {
  const match = /--project(?:_id)?[= ](\S+)/.exec(String(command || ''));

  return match ? match[1] : null;
}

// How long a boot may take before the run declares it dead and shuts the
// partial stack down. High enough for a slow port sweep: lsof stalling on a
// network mount takes a real boot past 60 seconds.
const DEFAULT_READY_TIMEOUT_MS = 180000;

/**
 * Resolve the emulator ready timeout from the environment.
 * @param {string} [raw] - The OMEGA_EMULATOR_READY_TIMEOUT value, in ms.
 * @returns {number} The timeout in milliseconds.
 */
function resolveReadyTimeout(raw) {
  if (raw === undefined || raw === '') {
    return DEFAULT_READY_TIMEOUT_MS;
  }

  const parsed = Number(raw);

  // A junk override fails loudly instead of silently racing an unknown timeout.
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`OMEGA_EMULATOR_READY_TIMEOUT must be a positive number of milliseconds, got "${raw}"`);
  }

  return parsed;
}

/**
 * The subset of `ports` something is actually listening on, the only ones a sweep
 * looks a holder up for: `lsof`, the one tool that maps a port to a pid, stats every
 * mounted filesystem first, seconds a call on a machine with a network mount. The
 * probe is the allocator's own bind primitive, in-process.
 * @param {number[]} ports - The ports a sweep is about to consider.
 * @param {(port: number) => Promise<boolean>} [isFree] - The probe (injectable).
 * @returns {Promise<number[]>} The held subset, deduped.
 */
async function heldPorts(ports, isFree = isPortFree) {
  const unique = [...new Set(ports || [])].filter((port) => Number.isInteger(port));
  const free = await Promise.all(unique.map((port) => isFree(port)));

  return unique.filter((port, index) => !free[index]);
}

/**
 * The pids LISTENING on a port, read solely for a port heldPorts() already proved is held.
 * A read that fails or overruns its limit names nobody, which is what every caller already
 * does with a port whose holder it cannot identify: report it, leave it running. So a
 * failed read can only ever spare a process, never take one.
 * @param {number} port - A port something is known to hold.
 * @param {object} [options] - `env`, as readPortHolders takes it.
 * @returns {number[]} The listening pids, or [] when the read fails.
 */
function listListeningPids(port, options) {
  try {
    return readPortHolders(port, options);
  } catch (error) {
    return [];
  }
}

/**
 * Every port the firebase config tells the emulator child to bind.
 *
 * Read from the config, never hard-coded: a brand may declare emulators this
 * CLI's allocator knows nothing about (eventarc, tasks), and those are exactly
 * the ones a boot cannot relocate.
 * @param {object} firebaseConfig - The parsed firebase config the child reads.
 * @returns {object} name to port, for every emulator that names a port.
 */
function declaredEmulatorPorts(firebaseConfig) {
  const declared = {};

  for (const [name, entry] of Object.entries(firebaseConfig?.emulators || {})) {
    if (Number.isInteger(entry?.port)) {
      declared[name] = entry.port;
    }
  }

  return declared;
}

/**
 * The boot's port plan: what the emulator child is about to bind.
 *
 * The resolved map wins over the declared value, because a bumped port is what
 * the child actually receives (via firebase.resolved.json). `https` is left
 * out: that is THIS process's TLS proxy, not the child's listener.
 * @param {object} declared - name to port, from the firebase config.
 * @param {object} resolved - This run's allocated map (already bumped).
 * @returns {Array<{name: string, port: number}>}
 */
function plannedEmulatorPorts(declared, resolved) {
  const plan = [];

  for (const [name, port] of Object.entries({ ...declared, ...resolved })) {
    if (name === 'https') {
      continue;
    }

    plan.push({ name: name, port: port });
  }

  return plan;
}

/**
 * The fail-fast report for a boot whose plan cannot work.
 * @param {Array<{name: string, port: number}>} blocked - The held planned ports.
 * @returns {string}
 */
function formatPortPreflightFailure(blocked) {
  const named = blocked.map(({ name, port }) => `port ${port} (${name})`).join(', ');
  const numbers = blocked.map(({ port }) => port).join(', ');

  return [
    `Port preflight failed: this emulator must bind ${named}, and something already holds ${blocked.length > 1 ? 'them' : 'it'}.`,
    'Another dev stack is in the way: a tower app on that port, another brand\'s `omega dev`, or an emulator a crashed run left behind.',
    `Stop whatever holds ${numbers} and run this again. Nothing was spawned, so there is no partial stack to clean up.`,
  ].join('\n  ');
}

/**
 * Stop the boot BEFORE firebase is spawned when the plan cannot work.
 *
 * The allocator already relocates around a busy port (N7 bump-if-taken), so a
 * plan that still names a held port names one this run cannot move off. Left
 * to firebase, that boot never prints its ready marker and the run burns the
 * whole ready timeout before anything says why
 * ([#332](https://github.com/Omega-JS-Stack/omega/issues/332)).
 * @param {Array<{name: string, port: number}>} planned - What the child will bind.
 * @param {(port: number) => Promise<boolean>} [isFree] - The probe (injectable).
 * @returns {Promise<void>} Rejects with the report when a planned port is held.
 */
async function assertPlannedPortsFree(planned, isFree = isPortFree) {
  const held = await heldPorts(planned.map(({ port }) => port), isFree);

  if (held.length === 0) {
    return;
  }

  throw new Error(formatPortPreflightFailure(planned.filter(({ port }) => held.includes(port))));
}

/**
 * Can this process be PROVEN to be an emulator process of THIS project? Holding
 * a port is not ownership: another project's live emulator may share the hub and
 * storage ports. Two proofs count, and anything else is left running: the pid
 * record this run wrote while the stack was attached (a java emulator names no
 * project reliably), or a command line that is emulator machinery AND names this
 * project id, which covers a leftover no live record mentions.
 * @param {object} candidate - { pid, command } as read from ps.
 * @param {object} [ownership] - { pids: number[], projectId: string|null }.
 * @returns {boolean}
 */
function isOwnedEmulatorProcess(candidate, ownership) {
  const pid = Number(candidate?.pid);
  const command = String(candidate?.command || '');

  // PID 1 is init, and a non-numeric row is a parse failure — never candidates.
  if (!Number.isInteger(pid) || pid <= 1) {
    return false;
  }

  if ((ownership?.pids || []).some((recorded) => Number(recorded) === pid)) {
    return true;
  }

  const projectId = ownership?.projectId;

  if (!projectId) {
    return false;
  }

  return EMULATOR_COMMAND.test(command) && commandNamesProject(command, projectId);
}

/**
 * Should the STOP path signal this recorded process? The OS hands pids out
 * again, so the live command line must agree: one that is not emulator
 * machinery, or that names another project (a neighbour brand's firestore jar),
 * is a stranger on our old number and is left running. A jar that names no
 * project (the pubsub emulator) is decided by the record alone.
 * @param {{pid: number|string, command: string}} candidate - One ps row.
 * @param {{pids: number[], projectId: string|null}} ownership - This run's record.
 * @returns {boolean}
 */
function isStoppableEmulatorProcess(candidate, ownership) {
  const command = String(candidate?.command || '');

  if (!EMULATOR_COMMAND.test(command)) {
    return false;
  }

  const named = commandProjectId(command);

  if (named && ownership?.projectId && named !== ownership.projectId) {
    return false;
  }

  return isOwnedEmulatorProcess(candidate, ownership);
}

/**
 * Should the STALE-RECORD reap signal this recorded process? The stop path's bar
 * first, then the live PARENT: a recycled number running a neighbour's pubsub
 * jar names no project and reads like our own leftover. A dead run's survivors
 * hang off PID 1 or another member of that run; a live stack's parent is one
 * this record never heard of. Ask it only once the record's root is proven dead.
 * @param {{pid: number|string, ppid: number|string, command: string}} candidate - One ps row.
 * @param {{pids: number[], projectId: string|null, rootPid: number|null}} ownership - The PREVIOUS record.
 * @returns {boolean}
 */
function isReapableRecordedProcess(candidate, ownership) {
  if (!isStoppableEmulatorProcess(candidate, ownership)) {
    return false;
  }

  const parent = Number(candidate?.ppid);

  if (parent === 1 || parent === Number(ownership?.rootPid)) {
    return true;
  }

  return (ownership?.pids || []).some((recorded) => Number(recorded) === parent);
}

/**
 * The ownership a pid record still supports, given its age. The record is never
 * deleted, so a run days later reads the last one, its numbers handed on by then:
 * the pids expire, and the ports with them, read only to settle what those pids
 * released. The project id survives: a command line proves it at any age.
 * @param {object|null} record - The parsed pid-record file.
 * @param {number} [now] - Epoch ms to age against (defaults to Date.now()).
 * @returns {{pids: number[], projectId: string|null, rootPid: number|null, ports: object}}
 */
function ownershipFromRecord(record, now) {
  const startedAt = Date.parse(record?.startedAt);
  const fresh = Number.isFinite(startedAt) && (now || Date.now()) - startedAt < PID_RECORD_MAX_AGE_MS;

  return {
    pids: fresh && Array.isArray(record?.pids) ? record.pids : [],
    projectId: record?.projectId || null,
    rootPid: record?.rootPid || null,
    ports: fresh && record?.ports ? record.ports : {},
  };
}

/**
 * Every descendant pid of `rootPid`, from one ps snapshot.
 *
 * Taken while the stack is UP: firebase-tools puts each java emulator in its
 * own process group and they reparent to PID 1 once orphaned, so neither the
 * group nor the parent link survives the moment the sweep needs it.
 * @param {number} rootPid - The spawned child's pid.
 * @param {object} [options] - `env`, as readProcessTable takes it.
 * @returns {number[]} rootPid plus every descendant, deduped.
 */
function collectDescendantPids(rootPid, options) {
  return [rootPid, ...descendantsOf(readProcessTable(options), rootPid)];
}

class EmulatorCommand extends BaseCommand {
  async execute() {
    // Custom-server mode exports no Cloud Functions to emulate (#584)
    if (refuseWhenCustom(this.main.firebaseProjectPath, 'emulator', { env: this.env })) return 1;
    if (refuseWhenToolsMissing(this.main.firebaseProjectPath, 'emulator', ['java', 'firebase'], { env: this.env })) return 1;

    // The emulator IS the backend's dev leg under brand-root `omega dev`, so it
    // shares the dev-log lane with `omega serve` (they never run together — same
    // ports). The firebase CHILD keeps its own dist/emulator.log (#197).
    this.attachVerbLog('dev');

    this.log(chalk.cyan('\n  Starting Firebase emulator (keep-alive mode)...\n'));
    this.log(chalk.gray('  Emulator will stay running until you press Ctrl+C\n'));

    // The boot default of the test-mode file the function workers watch. Only a
    // default: the next `npx omega test` overwrites it with its own mode, however
    // this emulator was started.
    writeTestMode(this.main.firebaseProjectPath, captureSyncedEnv({ env: this.env }));

    // Show the standard warning if the emulator boots in extended mode.
    if (this.env.TEST_EXTENDED_MODE) {
      this.log(chalk.yellow.bold(`\n  ${EXTENDED_MODE_WARNING[0]}`));
      EXTENDED_MODE_WARNING.slice(1).forEach((line) => this.log(chalk.yellow(`  ${line}`)));
      this.log(chalk.gray(`  (Tip: you can also flip mode per-run by setting TEST_EXTENDED_MODE on \`npx omega test\`.)`));
      this.log('');
    }

    // One stop for the whole command: the watcher's and the stack's
    const stop = hearStop();
    const watcher = new WatchCommand(this.main).startBackground({ stop });

    // The watcher hangs off THIS process, so the pid record's walk from the
    // emulator child cannot see it. Named here for the record, or a run that dies
    // without teardown leaves a nodemon no later stop path can name.
    this.backgroundWatcherPid = watcher ? watcher.child.pid : null;

    // Keep-alive: the emulator child IS the foreground process from the user's
    // perspective. HTTPS default-on for the interactive command (--no-https
    // disables); `omega test` never passes it, its harness talks plain http to hosting.
    let ended = null;
    try {
      const stopped = await this.withStack({ https: this.argv.https !== false, stop }, async ({ emulatorPorts, exitPromise }) => {
        // AFTER boot, so the forwarding targets the RESOLVED hosting port, not a
        // classic that may have bumped
        this.startStripeWebhookForwarding(emulatorPorts.hosting, { stop });

        // `--no-seed` parses as argv.seed === false. seedPersonas is fully
        // non-fatal: any failure logs a warning and the emulator keeps running.
        if (this.argv.seed !== false) {
          await this.seedPersonas(emulatorPorts);
        }

        // NOTE: a readiness MARKER for external drivers: it must print AFTER
        // seeding so drivers don't race the seed wipe. Change the text in
        // lockstep with @omega.js/devkit/test/e2e-harness.js.
        if (stop.ask() === null) this.log(chalk.gray('\n  Emulator ready. Press Ctrl+C to shut down...\n'));

        // Settles on its own only when the emulator does (a crash, firebase-tools stopping itself)
        ended = await exitPromise;
      });
      // The watcher is no part of the stack, so an end no stop asked for leaves it up
      await this.endProgram(watcher);
      this.log(chalk.gray('  Emulator stopped.\n'));
      const code = stopped === null ? ended.code ?? signalExitCode(ended.signal) : signalExitCode(stopped);
      if (code !== 0) process.exit(code);
    } catch (error) {
      this.logError(`Emulator error: ${error.message || error}`);
      await this.endProgram(watcher);
      process.exit(1);
    }
  }

  /**
   * Boot the stack, run `work` on it, and take it down, however that ends. The
   * first stop, heard from before the boot, starts the teardown: a firebase this
   * run spawned, one still booting too, goes through its shutdown to the orphan
   * sweep's end. A stop ahead of the spawn gives the stage one grace (2 s), so a
   * boot that never settles ends too. A second stop ends everything at once, and
   * what that skips the next boot clears.
   * @param {object} options - startEmulators' options, `stop` the run's hearStop (its own unless given).
   * @param {function(object): Promise<void>} work - Handed startEmulators' answer.
   * @returns {Promise<string|null>} The stop signal that ended it, null for none. Rejects as the boot or the work did.
   */
  async withStack({ stop = hearStop(), ...options }, work) {
    const up = (async () => {
      const started = await this.startEmulators({ ...options, stop });
      if (stop.ask() === null) await work(started);
    })();

    try {
      await Promise.race([up, stop.asked]);
      if (stop.ask() !== null) {
        this.log(chalk.gray('\n  Shutting down emulator... (Ctrl+C again ends everything at once; the next boot clears what that leaves)'));
      }
    } finally {
      await stop.unwind(up, () => this.takeDown());
    }
    return stop.ask() === null ? null : stop.ask().signal;
  }

  /**
   * Take down the stack this command spawned, one whose boot has not answered too;
   * nothing before the spawn. Every wait in it has an end, and it may run again.
   */
  async takeDown() {
    if (!this.spawned) return;
    await this.spawned.shutdown();
    await settlesWithin(this.spawned.exitPromise, STOP_GRACE_MS);
  }

  /**
   * Seed the running emulator with test personas so a developer can sign in
   * manually on any emulator-connected dev site (email + TEST_ACCOUNT_PASSWORD).
   * Fully non-fatal — the ENTIRE body is guarded; any failure (config load,
   * firebase-admin init, account creation) logs a warning and the emulator
   * keeps running. execute()'s catch would otherwise process.exit(1).
   */
  async seedPersonas(emulatorPorts) {
    try {
      this.log(chalk.cyan('\n  Seeding test personas...\n'));

      const projectDir = this.main.firebaseProjectPath;
      const functionsDir = path.join(projectDir, 'dist');

      // Load project config (same pattern as test-stack.js loadProjectConfig)
      const { hasOmegaConfig, loadConfig, loadEnv, resolvedBrandHost } = require('@omega.js/config');
      loadEnv(functionsDir, { env: this.env });

      let config = {};
      let domain = '';
      if (hasOmegaConfig(functionsDir)) {
        config = loadConfig(functionsDir, 'backend', { env: this.env }).config;
        // The brand's HOST, the one derivation the dev palette signs in with too.
        // Never the contact address: it is often on the apex while the site is a
        // subdomain of it.
        domain = resolvedBrandHost(config);
      }

      // Persona emails are `_test.<id>@{domain}` — without a domain every
      // createUser call fails with an invalid email. Skip cleanly instead.
      if (!domain) {
        this.logWarning('Skipping persona seeding: no brand.url in config/omega.json5 (personas are seeded on the brand host)');
        return;
      }

      // Point this process's own firebase-admin at the emulators, as the seed module's guards ask
      const firebaseAdmin = await pointAtEmulator(config.cloud?.config?.projectId || 'demo-test', emulatorPorts, config.cloud?.config?.storageBucket);

      const { TEST_ACCOUNT_PASSWORD } = require('../../test/test-accounts.js');
      const result = await seedProject({
        admin: firebaseAdmin,
        domain,
        config,
        projectDir,
      });

      if (result.accounts) {
        this.log(chalk.green(`\n  ✓ Personas seeded (${result.created} accounts)`));
        this.log(chalk.gray(`    Sign in on any emulator-connected dev site with email + password: ${TEST_ACCOUNT_PASSWORD}\n`));
      } else {
        this.logWarning('Persona seeding completed with errors (see above)');
      }
    } catch (e) {
      this.logWarning(`Persona seeding failed: ${e.message}`);
      this.log(chalk.gray('    The emulator is still running — seeding is non-fatal. Re-run with --no-seed to skip.\n'));
    }
  }

  /**
   * Boot the Firebase emulators, their output teed to the console and emulator.log, and answer once
   * they are ready. Whoever boots them takes them down: `shutdown()`, or `takeDown()` from the spawn on.
   * Functions report `testing` whatever the stage was composed for: the file lane is the developer's
   * local credentials, the runtime lane does no real side effect.
   * @param {object} [options]
   * @param {boolean} [options.https] - Front the public hosting port with the shared mkcert TLS proxy
   * @param {string} [options.environment] - What the stage composes dist/.env for: `development` unless named,
   *   never the shell's answer, so an exported ENVIRONMENT stages no production credential into a local boot.
   * @param {object} [options.stop] - The hearStop of the run this stack belongs to; the stack's own unless given.
   * @returns {Promise<{ child: ChildProcess, shutdown: () => Promise<number[]>, emulatorPorts: object }>}
   */
  async startEmulators(options) {
    const projectDir = this.main.firebaseProjectPath;

    // The emulator watches dist/ natively, so a re-stage IS the hot reload; the
    // stage watcher belongs to the boot ATTEMPT below. Pinned to `development`
    // unless named, so the composed dist/.env never follows the shell.
    const environment = options?.environment || 'development';
    await this.ensureStaged({ environment });

    // N7 port allocation: firebase.json values (classic defaults) when free,
    // bump-if-taken — a second brand's stack relocates instead of the old
    // behavior of KILLING the incumbent. Explicit config `ports` pins never
    // bump (busy pin = hard error).
    const wanted = loadEmulatorPorts(projectDir);

    // HTTPS, as `omega serve` and web's `omega dev` do it: the PUBLIC hosting port
    // speaks TLS through the mkcert proxy and hosting moves to an internal
    // plain-http port. No mkcert means plain http on the public port.
    let httpsCerts = null;
    if (options?.https) {
      const { ensureLocalHttpsCerts, mkcertInstallHint } = require('@omega.js/devkit/local-https');
      const log = (line) => this.log(chalk.gray(`  ${line}`));
      httpsCerts = await ensureLocalHttpsCerts({ certsDir: path.join(this.getTempPath(), 'certs'), log, env: this.env });

      if (httpsCerts) {
        wanted.https = wanted.hosting;
        wanted.hosting = 5443;
      } else {
        this.log(chalk.yellow('  HTTPS disabled — could not obtain certificates.'));
        this.log(chalk.yellow(`  Install mkcert for trusted local HTTPS: ${mkcertInstallHint()}\n`));
      }
    }

    // Crash leftovers first, MACHINE-WIDE: an ORPHAN of the emulator family is
    // nobody's, so it goes whatever project it names and whatever port it holds.
    // Live stacks, reload watchers and other users' processes are never
    // candidates (emulator-orphans.js).
    await this.reapMachineOrphans();

    // Then the leftovers no ORPHAN test can reach: a dead run's members that
    // still hang off another member of that same dead run. The record naming
    // them is about to be overwritten by this boot — read it while it still
    // exists ([#721](https://github.com/Omega-JS-Stack/omega/issues/721)).
    const recorded = this.readEmulatorOwnership();
    const ownership = {
      pids: recorded.pids,
      projectId: this.loadProjectId(projectDir) || recorded.projectId,
      rootPid: recorded.rootPid,
      ports: recorded.ports,
    };
    await this.reapStaleRecordedProcesses(ownership);

    const stop = options?.stop;
    return bootPastLostPort((taken) => this.bootEmulatorStack({ projectDir, environment, wanted, httpsCerts, taken, stop }), {
      stopped: () => Boolean(stop?.ask()),
      log: (line) => this.log(chalk.yellow(`  ${line}`)),
      holdersOf: (port) => this.describePortHolders(port),
    });
  }

  /**
   * ONE boot attempt: allocate the ports, publish them, start firebase-tools and wait for the ready
   * marker. Each attempt owns its stage watcher, which goes with its emulator child.
   * @param {object} attempt
   * @param {string} attempt.projectDir - The firebase project directory.
   * @param {string} attempt.environment - The environment each re-stage composes for.
   * @param {object} attempt.wanted - The wanted name to port map (firebase.json + https).
   * @param {object|null} attempt.httpsCerts - The mkcert pair, when HTTPS is on.
   * @param {Set<number>} attempt.taken - Ports a previous attempt proved something else is holding.
   * @param {object} [attempt.stop] - The run's hearStop.
   * @returns {Promise<{ child: ChildProcess, shutdown: () => Promise<number[]>, emulatorPorts: object, bumped: string[], exitPromise: Promise<object> }>}
   */
  async bootEmulatorStack({ projectDir, environment, wanted, httpsCerts, taken, stop }) {
    // The newest attempt owns the shared artifacts. A first attempt's child can
    // close LATE, after the retry published its own map, and both carry the same
    // process.pid, so only this stamp tells them apart.
    const attempt = this.activeAttempt = (this.activeAttempt || 0) + 1;
    const stageWatch = this.startStageWatch({ environment });

    const { ports: emulatorPorts, bumped } = await resolvePorts({
      wanted,
      pins: this.loadPortPins(projectDir),
      // A FRESH claimed set per attempt: the allocator claims every port it
      // hands out into it, so carrying one over would bump the whole map. The
      // only thing an attempt inherits is what the last one proved is taken.
      claimed: new Set(taken),
    });

    // The allocator has relocated around every busy port it owns, so one still
    // held is a port this run cannot move off. Named now, instead of a stack that
    // never comes up and burns the whole ready timeout.
    try {
      await this.preflightEmulatorPorts(projectDir, emulatorPorts);
    } catch (error) {
      // Nothing is spawned yet, but the stage watcher is: it is normally torn
      // down with the emulator child, and this boot will never have one.
      stageWatch.close();
      throw error;
    }

    // A resolved port firebase.json does not carry (a bump or a config pin) needs a
    // patched copy NEXT TO it (same dir, so relative paths keep resolving), booted
    // with --config; so does the https flip (hosting moves to the internal port).
    let configFlag = '';
    const firebaseConfig = JSON5.parse(jetpack.read(path.join(projectDir, 'firebase.json')));
    if (httpsCerts || Object.entries(emulatorPorts).some(([name, port]) => firebaseConfig.emulators?.[name] && firebaseConfig.emulators[name].port !== port)) {
      const resolvedName = 'firebase.resolved.json';
      for (const [name, port] of Object.entries(emulatorPorts)) {
        if (firebaseConfig.emulators?.[name]) {
          firebaseConfig.emulators[name].port = port;
        }
      }
      writeJson(path.join(projectDir, resolvedName), firebaseConfig);
      configFlag = ` --config ${resolvedName}`;
      if (bumped.length > 0) {
        this.log(chalk.yellow(`  Ports in use — bumped: ${bumped.map((name) => `${name}→${emulatorPorts[name]}`).join(', ')} (booting via ${resolvedName})`));
      }
      if (httpsCerts) {
        this.log(chalk.gray(`  Hosting moves to internal :${emulatorPorts.hosting} under the HTTPS proxy on :${emulatorPorts.https} (booting via ${resolvedName})`));
      }
    }

    // Publish the resolved map: the command's env for its own children (functions
    // workers inherit through the firebase spawn; URL getters read OMEGA_*_PORT)
    // and the ports file for sibling processes of this brand (`omega test`
    // against a running emulator, `omega dev`, the e2e harness).
    Object.assign(this.env, portsToEnv(emulatorPorts));
    writePortsFile(projectDir, emulatorPorts);

    // Start the TLS terminator now — requests 502 until hosting is up, then
    // https://localhost:<https> serves the whole surface. Torn down with the
    // emulator child (close handler below).
    let httpsProxy = null;
    if (httpsCerts) {
      const { startLocalHttpsProxy } = require('@omega.js/devkit/local-https');
      httpsProxy = startLocalHttpsProxy({
        port: emulatorPorts.https,
        targetPort: emulatorPorts.hosting,
        certs: httpsCerts,
        log: (line) => this.log(chalk.green(`  ${line}`)),
      });
    }

    // Wipe stale firebase-tools debug logs + any leftover @omega.js/backend logs from older versions.
    this.sweepStaleLogs();

    // The emulator child's own log, beside firebase-tools' *-debug.log files.
    // The reset sentinel lets `omega test` ask this long-lived log for a fresh
    // slate mid-run; the poll + roll live in the shared child-log sink.
    const logPath = this.getLogsPath('emulator.log');
    const childLog = createChildLog({
      logPath,
      resetPath: this.getTempPath('emulator.log.reset'),
    });

    // Write pre-emulator info to log file
    if (this.env.TEST_EXTENDED_MODE) {
      EXTENDED_MODE_WARNING.forEach((line) => childLog.write(`${line}\n`));
      childLog.write('\n');
    }

    this.log(chalk.gray(`  Logs saving to: ${logPath}`));

    const { env, removeTemp } = stackEnv(emulatorPorts, { https: Boolean(httpsCerts), warn: (line) => this.logWarning(`  ${line}`), env: this.env });
    const readCrash = crashReader(projectDir, emulatorPorts);

    // Through the host's own shell, so its PATH resolves `firebase` the way the interactive shell does.
    // A group of its own is what shutdown() signals whole (sh, firebase and its direct children), and a
    // stop runs that shutdown: a Ctrl+C beside its SIGTERM is two to firebase-tools, which then leaves its jars.
    const { child, closed } = spawnShell(`firebase emulators:start ${EMULATOR_FLAGS}${configFlag}`, {
      cwd: projectDir,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      ownGroup: true,
      stop,
      endWith: () => shutdown(),
    });

    // Readiness is firebase-tools' own "All emulators ready!" line, never a
    // listening port: it binds the functions socket seconds before the functions
    // are loadable, and a request in that window fails.
    let readyResolve;
    let readyReject;
    const readyPromise = new Promise((resolve, reject) => {
      readyResolve = resolve;
      readyReject = reject;
    });
    closed.catch(readyReject);
    let ready = false;
    const READY_MARKER = /All emulators ready/i;

    // The other end of a boot: something took a port between the allocator's probe
    // and the bind. Read here, so the retry need not wait out the ready timeout,
    // and TAGGED, so the caller retries this failure and no other.
    let inUsePort = null;
    const noteAddressInUse = (text) => {
      if (ready || inUsePort) return;

      inUsePort = addressInUsePort(text, Object.values(emulatorPorts));
      if (inUsePort) readyReject(tagLostPort(new Error(`Emulator could not bind port ${inUsePort}: something took it between the port probe and the bind`), emulatorPorts, inUsePort));
    };

    child.stdout.on('data', (data) => {
      const text = data.toString();
      process.stdout.write(data);
      childLog.write(data);
      if (!ready && READY_MARKER.test(text)) {
        ready = true;
        readyResolve();
      }
      noteAddressInUse(text);
    });

    child.stderr.on('data', (data) => {
      const text = data.toString();
      process.stderr.write(data);
      childLog.write(data);
      // firebase-tools prints the ready line to stderr sometimes — watch both.
      if (!ready && READY_MARKER.test(text)) {
        ready = true;
        readyResolve();
      }
      noteAddressInUse(text);
    });

    // Track exit state so shutdown() can resolve when the process is gone
    let exitPromiseResolve;
    const exitPromise = new Promise((resolve) => {
      exitPromiseResolve = resolve;
    });

    child.on('close', (code, signal) => {
      childLog.close();
      // The TLS proxy lives in THIS process, so it releases the public port with
      // the stack. Never gated on the attempt: the handle is the attempt's OWN
      // server, and a skipped close strands the port for the CLI's whole life.
      if (httpsProxy) {
        httpsProxy.close();
        httpsProxy.closeAllConnections?.();
      }
      // Only the attempt still in charge retracts the port map and the resolved
      // config: there is one of each per project, and a retried boot has replaced
      // both by the time a late first attempt closes. Retracting them then would
      // unpublish the stack that is up.
      if (this.activeAttempt === attempt) {
        clearPortsFile(projectDir);
        try { fs.unlinkSync(path.join(projectDir, 'firebase.resolved.json')); } catch (e) { /* not a bumped run */ }
      }
      removeTemp();
      exitPromiseResolve({ code, signal });
      // If we exited before becoming ready, fail the readiness wait too
      if (!ready) {
        readyReject(Object.assign(new Error(`Emulator child exited before ready (code=${code}, signal=${signal})`), { exitCode: code }));
      }
    });

    // The stage watcher lives exactly as long as the emulator child — bound
    // here, before the readiness wait, so a boot that never comes up takes it
    // down too ([#304](https://github.com/Omega-JS-Stack/omega/issues/304)).
    exitPromise.then(() => stageWatch.close());

    // shutdown() signals the whole group `ownGroup` gave the child (sh, firebase and its direct
    // children), hence the negative pid: ending the sh wrapper alone leaves the rest up.
    const killGroup = (signal) => {
      try {
        process.kill(-child.pid, signal);
      } catch (e) {
        // ESRCH = group already dead. EPERM = macOS kill(2) quirk when the
        // group's remaining members are zombies awaiting reap. It must NEVER
        // throw out of shutdown(), which would skip the orphan sweep: that
        // sweep is the safety net for anything a failed signal left behind.
        if (e.code !== 'ESRCH' && e.code !== 'EPERM') {
          this.log(chalk.yellow(`  killGroup(${signal}) failed: ${e.message} — relying on the orphan sweep`));
        }
      }
    };

    const takeStackDown = async () => {
      // 0. Re-record the pid set, the last moment ownership is readable: the boot
      // snapshot misses every worker spawned since, and once the parent is gone
      // the descendants reparent to PID 1.
      try {
        this.writeEmulatorPidRecord(child.pid, this.loadProjectId(projectDir), emulatorPorts);
      } catch (error) { this.logWarning(`Could not re-record emulator pids (${error.message}): the boot record stands, so a process started since may be left running`); }

      // 1. Signal the process group (sh + firebase + direct children)
      if (child.exitCode === null && child.signalCode === null) {
        killGroup('SIGTERM');

        // Wait up to 5s for clean exit, then SIGKILL the group
        if (!await settlesWithin(exitPromise, 5000)) {
          killGroup('SIGKILL');
          await settlesWithin(exitPromise, 3000);
        }
      }

      // 2. The jars the group signal cannot reach. One whose firebase died before this teardown is in no
      // record, its parent being gone, so the stack's own temp folder in its environment is the proof.
      try {
        const left = await endStack(env.TMPDIR, { env: this.env });
        if (left > 0) this.log(chalk.gray(`  Stopped ${left} process${left > 1 ? 'es' : ''} its firebase left behind.`));
      } catch (error) { this.logWarning(`  What firebase left behind is taken by its pid record alone: ${error.message}`); }

      // 3. What the record names besides, the watcher say, and the ports, proved to have come back.
      // The shared hub/storage ports belong to this run only when nothing bumped.
      return this.terminateRecordedEmulatorProcesses(emulatorPorts, { sweepShared: bumped.length === 0 });
    };
    // One teardown per stack: every caller waits on the same run of it
    let shutdownRun = null;
    const shutdown = () => (shutdownRun ??= takeStackDown());
    this.spawned = { shutdown, exitPromise };

    // A boot that never comes up has still spawned the shell, firebase and maybe
    // a jar, and the caller has no handle on them yet. So a failed boot takes the
    // normal stop path before its error propagates.
    const readyTimeoutMs = resolveReadyTimeout(this.env.OMEGA_EMULATOR_READY_TIMEOUT);
    try {
      if (!await settlesWithin(readyPromise, readyTimeoutMs)) {
        throw new Error(`Emulator did not print "All emulators ready" within ${readyTimeoutMs}ms`);
      }
    } catch (error) {
      // Read once the stack is down: its logs are whole, and a port still held is a stranger's.
      throw readCrash(error, await shutdown());
    }

    // Every java emulator exists now, so record the pids: the sweep after a
    // shutdown proves its own orphans by them. Non-fatal: without a record it
    // falls back to command-line proof and spares anything it cannot place.
    try {
      this.writeEmulatorPidRecord(child.pid, this.loadProjectId(projectDir), emulatorPorts);
    } catch (error) {
      this.logWarning(`Could not record emulator pids (${error.message}) — the orphan sweep will only spare, never over-reach`);
    }

    return { child, shutdown, emulatorPorts, bumped, exitPromise };
  }

  /**
   * Boot emulators and run a single command against them, the stack down when the
   * command exits or the run is asked to stop, which ends the command too.
   *
   * No current caller: `omega emulator` keeps its stack through execute(), and
   * `omega test` boots through startEmulators(). Kept for programmatic embedding.
   *
   * @param {string} command - shell command to run while emulators are up
   */
  async runWithEmulator(command) {
    let code = null;
    const stop = hearStop();
    await this.withStack({ stop }, async () => {
      ({ code } = await spawnShell(command, {
        cwd: this.main.firebaseProjectPath,
        env: { ...this.env, FORCE_COLOR: '1' },
        stdio: 'inherit',
        stop,
      }).closed);
    });

    if (code !== 0) {
      throw Object.assign(new Error(`Command exited with code ${code}`), { code });
    }
  }

  /**
   * Sweep the ports this boot is about to bind and fail fast when one is held.
   * The config's own `emulators` block adds what the allocator does not own (an
   * eventarc or tasks port a brand declared), the half that cannot bump. An
   * unreadable config means no extra ports, never a boot failure on its own.
   * @param {string} projectDir - The firebase project directory.
   * @param {object} emulatorPorts - This run's resolved port map.
   * @param {Function} [isFree] - Port probe (injectable).
   * @returns {Promise<Array<{name: string, port: number}>>} The plan that cleared.
   */
  async preflightEmulatorPorts(projectDir, emulatorPorts, isFree = isPortFree) {
    let declared = {};

    try {
      declared = declaredEmulatorPorts(JSON5.parse(jetpack.read(path.join(projectDir, 'firebase.json'))));
    } catch (error) { /* no readable config, so the resolved map is the whole plan */ }

    const planned = plannedEmulatorPorts(declared, emulatorPorts);
    await assertPlannedPortsFree(planned, isFree);

    return planned;
  }

  /** The sweeps' one-process read (emulator-orphans.js), in this command's environment and voice. */
  sweepReader(readProcess = (pid) => readProcessRow(pid, { env: this.env })) {
    return emulatorOrphans.sweepReader(readProcess, (message) => this.logWarning(`  ${message}`));
  }

  /**
   * Who is listening on a port right now: pid and command line, for a report.
   *
   * READ ONLY, deliberately: a port this run could not bind is held by someone
   * else's live process, and nothing here signals one it cannot prove is its own.
   * @param {number} port - The port to name a holder for.
   * @param {object} [seams]
   * @param {Function} [seams.listPids] - Port to pid lookup (injectable).
   * @param {Function} [seams.readCommand] - The `ps` read (injectable).
   * @returns {Array<{pid: number, command: string}>} The command '' for a holder that is gone or could not be read.
   */
  describePortHolders(port, { listPids = (held) => listListeningPids(held, { env: this.env }), readCommand = (pid) => this.sweepReader()(pid)?.command || '' } = {}) {
    return listPids(port).map((pid) => ({ pid: Number(pid), command: readCommand(pid) }));
  }

  /**
   * Read explicit port pins from the brand config's `ports` section (N7).
   * Lenient — a missing/broken config means no pins, never a boot failure.
   */
  loadPortPins(projectDir) {
    try {
      const { hasOmegaConfig, loadConfig } = require('@omega.js/config');
      const functionsDir = path.join(projectDir, 'dist');
      if (!hasOmegaConfig(functionsDir)) {
        return {};
      }
      const config = loadConfig(functionsDir, 'backend', { env: this.env }).config;
      return config.ports && typeof config.ports === 'object' ? config.ports : {};
    } catch (error) {
      return {};
    }
  }

  /**
   * The project this stack serves, read from the brand config. Lenient like
   * loadPortPins() — a missing/broken config means no project id, which the
   * ownership matcher treats as "no evidence", never a boot failure.
   */
  loadProjectId(projectDir) {
    try {
      const { hasOmegaConfig, loadConfig } = require('@omega.js/config');
      const functionsDir = path.join(projectDir, 'dist');
      if (!hasOmegaConfig(functionsDir)) {
        return null;
      }
      return loadConfig(functionsDir, 'backend', { env: this.env }).config.cloud?.config?.projectId || null;
    } catch (error) {
      return null;
    }
  }

  /**
   * The ownership evidence this run can offer the sweep: the pids it recorded
   * when its stack came up, and the project it belongs to. Recorded pids age
   * out — see ownershipFromRecord().
   * @returns {{pids: number[], projectId: string|null, rootPid: number|null}}
   */
  readEmulatorOwnership() {
    return ownershipFromRecord(jetpack.read(this.getTempPath(PID_RECORD_FILE), 'json'));
  }

  /**
   * Record the stack's pids while it is UP, so a later sweep can prove which
   * orphans are its own: the emulator child's descendants, plus the background
   * watcher, which hangs off the CLI process instead. The port map rides along
   * for the NEXT boot's stale reap, since a pid it kills names no port.
   * @param {number} rootPid - The spawned child's pid.
   * @param {string|null} projectId - The project this stack serves.
   * @param {object} [ports] - This run's resolved port map.
   */
  writeEmulatorPidRecord(rootPid, projectId, ports) {
    const existing = this.readEmulatorOwnership();

    // UNION with what this run already recorded: a later snapshot can only see
    // what is still attached, and a child that orphaned in between is exactly
    // the one the sweep exists for. Pids of processes that have since exited
    // cost nothing — signaling one is a caught ESRCH.
    const previous = existing.pids.length > 0 && existing.rootPid === rootPid ? existing.pids : [];
    // NAME DEPENDENCY: if this record misses the watcher, the command-line fallback
    // (EMULATOR_COMMAND, /emulator|firebase/i) only catches it because watch.js bakes
    // the `emulator.log.reset` sentinel PATH into nodemon's --exec argv. Rename that
    // sentinel and the watcher stops matching — spared by every stop path, immortal.
    const watcher = this.backgroundWatcherPid ? collectDescendantPids(this.backgroundWatcherPid, { env: this.env }) : [];
    const pids = [...new Set([...previous, ...collectDescendantPids(rootPid, { env: this.env }), ...watcher])];

    writeJson(this.getTempPath(PID_RECORD_FILE), {
      pids: pids,
      projectId: projectId || null,
      rootPid: rootPid,
      ports: ports || {},
      startedAt: new Date().toISOString(),
    });

    return pids;
  }

  /**
   * Terminate the stack this run RECORDED, then prove its ports came back. Each
   * java emulator has its OWN process group, so shutdown()'s group signal misses
   * it and the pid record is the link left. The owned-orphan sweep runs BEFORE
   * the port check, since it can still free a port; the check only REPORTS, and
   * nothing is signaled for holding one.
   * @param {object} emulatorPorts - This run's resolved port map.
   * @param {object} [options]
   * @param {boolean} [options.sweepShared] - The shared hub/storage ports too (a bumped run does not own them).
   * @returns {Promise<number[]>} The ports still held, none of them by a process this run could prove its own.
   */
  async terminateRecordedEmulatorProcesses(emulatorPorts, { sweepShared = true } = {}) {
    const ownership = this.readEmulatorOwnership();
    const read = this.sweepReader();
    // Each pid's row as the latest read answered it, so the force proves identity without one more `ps`.
    const rows = new Map();
    const alive = (pids) => pids.filter((pid) => rows.set(pid, read(pid)).get(pid) !== null);
    const isOurs = (pid) => isStoppableEmulatorProcess({ pid: pid, command: rows.get(pid).command }, ownership);

    // Gone already (the group signal took it), not ours anymore, or unreadable: not signalled.
    const targets = alive(ownership.pids.map(Number)).filter(isOurs);

    // The grace window, then whatever still stands as ours is forced, and the
    // second grace runs before the port wait below asks about its ports.
    const { forced, spared } = await endProcesses(targets, { alive: alive, mayForce: isOurs });
    const stopped = targets.length - spared.length;

    if (stopped > 0) {
      this.log(chalk.gray(`  Stopped ${stopped} recorded emulator process${stopped > 1 ? 'es' : ''}${forced.length > 0 ? ` (${forced.length} needed SIGKILL)` : ''}.`));
    }

    // Anything of ours the record could not name is the sweep's to take, and
    // it runs while the ports still matter — before the verdict below.
    await this.terminateOrphanedEmulatorProcesses(emulatorPorts, { sweepShared: sweepShared });

    // The ports are the only proof that matters to the NEXT boot.
    const { https: _httpsPort, ...checkable } = emulatorPorts || {};
    const held = await emulatorOrphans.waitForPortsReleased(Object.values(checkable));

    if (held.length > 0) {
      this.logWarning(`Emulator ports still in use after shutdown: ${held.join(', ')} (everything this run could prove it owns is stopped; whatever holds them did not prove to be ours)`);
    }
    return held;
  }

  /**
   * Terminate what still listens on THIS RUN's ports once the main child is gone:
   * java emulators often survive it. A port only decides where to LOOK, and
   * isOwnedEmulatorProcess() decides what to signal, since another project's live
   * emulator may hold the shared hub/storage ports.
   * @param {object} emulatorPorts - This run's resolved port map; none, no sweep.
   * @param {object} [options]
   * @param {boolean} [options.sweepShared] - The shared hub/storage ports too; a bumped run passes false.
   * @param {Function} [options.isFree] - Port probe (injectable).
   * @param {Function} [options.listPids] - Port to pid lookup (injectable).
   */
  async terminateOrphanedEmulatorProcesses(emulatorPorts, { sweepShared = true, isFree = isPortFree, listPids = (port) => listListeningPids(port, { env: this.env }) } = {}) {
    if (!emulatorPorts) {
      return;
    }

    // `https` is OUR in-process TLS proxy (closed with the child), never an
    // orphaned java emulator — sweeping it would signal this very process
    // on a close-timing race.
    const { https: _httpsPort, ...sweepable } = emulatorPorts;
    const ports = Object.values(sweepable);
    if (sweepShared) {
      ports.push(CLASSIC_PORTS.hub, CLASSIC_PORTS.storage);
    }

    const ownership = this.readEmulatorOwnership();

    // The probe is the only await, and it runs before a single signal is sent.
    // The kill loop itself stays synchronous, so Ctrl+C spam cannot land
    // between two signals of the same sweep.
    const read = this.sweepReader();
    let terminated = 0;
    let spared = 0;

    for (const port of await heldPorts(ports, isFree)) {
      for (const pid of listPids(port)) {
        const live = read(pid);

        // Gone, or unreadable: the record alone would prove a recorded number ours.
        if (live === null || live === emulatorOrphans.UNREADABLE) continue;

        if (!isOwnedEmulatorProcess({ pid: pid, command: live.command }, ownership)) {
          spared++;
          continue;
        }

        try {
          process.kill(Number(pid), 'SIGKILL');
          terminated++;
        } catch (e) { /* vanished since the read */ }
      }
    }

    if (terminated > 0) {
      this.log(chalk.gray(`  Cleaned up ${terminated} orphaned emulator process${terminated > 1 ? 'es' : ''}.`));
    }

    if (spared > 0) {
      this.log(chalk.gray(`  Left ${spared} process${spared > 1 ? 'es' : ''} on these ports alone — not this project's emulator.`));
    }
  }

  /**
   * Pre-boot reap of every ORPHANED emulator-family process on the MACHINE
   * ([#781](https://github.com/Omega-JS-Stack/omega/issues/781)).
   *
   * The verdict, the escalation and the settle wait all live in
   * cli/commands/emulator-orphans.js, which reads the world through seams; this
   * is the wiring: the boot's own settle windows and the boot's voice.
   * @param {object} [seams] - The sweep's seams (tests state a process table here).
   */
  async reapMachineOrphans(seams) {
    const log = (message) => this.log(chalk.gray(`  ${message}`));
    await emulatorOrphans.reapMachineOrphans({ graceMs: STOP_GRACE_MS, log, env: this.env, ...seams });
  }

  /**
   * Pre-boot reap of a STALE pid record, by pid, before this boot overwrites it: it reaches a
   * dead run's member still hanging off another, the reload watcher say, which no orphan test does.
   * Two proofs: the ROOT pid is gone (a live or unreadable one means nobody's to reap), and each
   * LIVE row still reads as this project's machinery hanging off that dead run
   * (isReapableRecordedProcess), asked again before the force, since the OS hands numbers out again.
   * @param {{pids: number[], projectId: string|null, rootPid: number|null, ports: object}} ownership - The PREVIOUS record.
   * @param {object} [seams]
   * @param {Function} [seams.readProcess] - The one-process read (injectable), sweepReader's own unless given.
   * @param {Function} [seams.kill] - The signal (injectable).
   * @param {Function} [seams.isFree] - Port probe for the settle wait (injectable).
   */
  async reapStaleRecordedProcesses(ownership, { readProcess, kill = process.kill, isFree = isPortFree } = {}) {
    const rootPid = Number(ownership?.rootPid);

    // Staleness is proved BY the root, so a record that names no usable one is no
    // kill order: read as "no root answering", it would take down a LIVE stack of
    // this same project.
    if (!Number.isInteger(rootPid) || rootPid <= 1) {
      return;
    }

    // A root still answering is a run still up. A root whose number was
    // recycled onto a stranger reads the same and is also left alone: erring
    // toward "somebody is using this" is the only safe direction here, for a
    // root that could not be read too.
    const read = this.sweepReader(readProcess);
    if (read(rootPid) !== null) return;

    const targets = [];
    let spared = 0;

    for (const recorded of ownership?.pids || []) {
      const pid = Number(recorded);

      // Never this run or its parent. `omega emulator` matches the machinery
      // signature by NAME, so a recorded number recycled onto this very process
      // would otherwise make the boot signal itself.
      if (pid === process.pid || pid === process.ppid) {
        continue;
      }

      const live = read(pid);

      // Gone: nothing to do. One that could not be read proves nothing, so it is spared below.
      if (live === null) continue;

      if (!isReapableRecordedProcess({ ...live, pid: pid }, ownership)) {
        spared++;
        continue;
      }

      targets.push(pid);
    }

    // The exit watch reads through the same `ps` seam the identity proof does,
    // and the escalation re-proves identity on the row as it reads NOW.
    const ended = await endProcesses(targets, {
      kill: kill,
      alive: (pids) => pids.filter((pid) => read(pid) !== null),
      mayForce: (pid) => isReapableRecordedProcess({ ...read(pid), pid: pid }, ownership),
    });
    const killed = ended.forced;

    spared += ended.spared.length;

    // Only what actually went down: a target that outlived the grace window and
    // came back as somebody else's number is spared, so counting the kill
    // ORDERS would report it reaped and left alone in the same breath.
    const downed = targets.length - ended.spared.length;

    if (downed > 0) {
      this.log(chalk.gray(`  Reaped ${downed} recorded process${downed > 1 ? 'es' : ''} left by a previous run${killed.length > 0 ? ` (${killed.length} needed SIGKILL)` : ''}.`));

      // A signal is not an exit: a jar mid-unwind can answer FREE on a port it
      // is about to keep holding, the "probed free, then failed to bind" the
      // retry above catches. So the numbers go first (endProcesses' second
      // grace), THEN the ports are asked.
      const lingering = ended.left;

      if (lingering.length > 0) {
        this.logWarning(`Pid${lingering.length > 1 ? 's' : ''} ${lingering.join(', ')} outlived SIGKILL; the port check below is the last word on ${lingering.length > 1 ? 'them' : 'it'}`);
      }

      // A SIGKILLed JVM holds its listener for a moment, and the allocator probes
      // these ports next. A pid does not say which port it held, so the record's
      // whole map is waited on, but for `https`: the dead run's in-process TLS
      // proxy held that one, never a jar.
      const { https: _httpsPort, ...settleable } = ownership?.ports || {};

      if (Object.keys(settleable).length === 0) {
        this.log(chalk.gray('  The record named no ports, so nothing was waited on; the allocation probe is the only check on what this reap just freed.'));
      }

      const held = await emulatorOrphans.waitForPortsReleased(Object.values(settleable), { isFree });

      if (held.length > 0) {
        this.log(chalk.gray(`  Port${held.length > 1 ? 's' : ''} ${held.join(', ')} still closing after the reap; the allocator will bump around ${held.length > 1 ? 'them' : 'it'}.`));
      }
    }

    if (spared > 0) {
      this.log(chalk.gray(`  Left ${spared} recorded pid${spared > 1 ? 's' : ''} alone: not proven to be this project's emulator.`));
    }
  }
}

// Static, alongside the pipeline's precedent — the ownership decision is pure,
// so tests exercise it directly with real `ps` rows instead of live processes.
EmulatorCommand.resolveReadyTimeout = resolveReadyTimeout;
EmulatorCommand.heldPorts = heldPorts;
EmulatorCommand.listListeningPids = listListeningPids;
EmulatorCommand.plannedEmulatorPorts = plannedEmulatorPorts;
EmulatorCommand.assertPlannedPortsFree = assertPlannedPortsFree;
EmulatorCommand.isOwnedEmulatorProcess = isOwnedEmulatorProcess;
EmulatorCommand.isStoppableEmulatorProcess = isStoppableEmulatorProcess;
EmulatorCommand.isReapableRecordedProcess = isReapableRecordedProcess;
EmulatorCommand.ownershipFromRecord = ownershipFromRecord;
EmulatorCommand.collectDescendantPids = collectDescendantPids;

module.exports = EmulatorCommand;
