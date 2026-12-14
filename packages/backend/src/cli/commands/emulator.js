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
const { addressInUsePort, portLostInCrash, bootPastLostPort, tagLostPort } = require('./emulator-lost-port');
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

// How long a recorded pid stays evidence. The record is rewritten at boot and
// again at shutdown, so a live run's is always seconds old; anything older
// belongs to a run that died without teardown. Pids get RECYCLED, and a
// recorded pid is a kill order the sweep acts on without further proof — past
// this bound the number is no longer known to name the process it named.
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
// partial stack down. The default absorbs a slow port sweep — lsof stalling on
// a network mount takes a real boot past the old 60s cap, which failed every
// self-booting lane on such a machine
// ([#332](https://github.com/Omega-JS-Stack/omega/issues/332)).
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
 * @returns {number[]} The listening pids, or [] when the read fails.
 */
function listListeningPids(port) {
  try {
    return readPortHolders(port);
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
 * Can this process be PROVEN to be an emulator process of THIS project?
 *
 * The sweep used to signal whatever was listening on its ports, which
 * terminated another project's live emulator sharing the hub/storage ports
 * ([#274](https://github.com/Omega-JS-Stack/omega/issues/274)). Occupying a
 * port is not ownership; only these two proofs are:
 *
 *   1. The pid record this run wrote when it spawned the stack. Primary,
 *      because the java emulators name no project on their own — and they
 *      reparent to PID 1 when orphaned, so the record made while they were
 *      still attached is the only surviving link.
 *   2. A command line that is emulator machinery AND names this project id
 *      (the firestore emulator's `--project_id`), which covers a leftover from
 *      an earlier run of the same project that no live record mentions.
 *
 * Anything else is somebody else's process and is left running.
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
 * Should the STOP path signal this recorded process?
 *
 * The stop path has no port to narrow by — it walks the record itself — so the
 * recorded pid alone would be the whole proof, and pids get RECYCLED. The live
 * command line is the second half: a recorded number that now names something
 * that is not emulator machinery is a stranger the OS handed our pid to, and
 * it is left running ([#274](https://github.com/Omega-JS-Stack/omega/issues/274)).
 *
 * Recycling inside the SAME machinery is the harder half: a recorded number
 * that now runs the neighbouring brand's firestore jar reads as ours on the pid
 * alone. A jar that names a project id names it truthfully, so when this run
 * knows its own project id and the live command line disagrees, the number is
 * recycled and the process is left running. A jar that names none (the pubsub
 * emulator) is decided by the record, as before.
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
 * Should the STALE-RECORD reap signal this recorded process?
 *
 * The stop path's bar first (isStoppableEmulatorProcess): emulator machinery
 * that does not name a different project. That bar decides a jar naming NO
 * project — the pubsub emulator — on record membership alone, and a record is a
 * list of NUMBERS: a recycled number now running the NEIGHBOUR brand's pubsub
 * jar reads exactly like our own leftover
 * ([#730](https://github.com/Omega-JS-Stack/omega/issues/730)).
 *
 * So the live PARENT is the second proof, and it is only ever asked of a record
 * whose root is already proven dead. A dead run's survivors are reparented (PID
 * 1, where every orphan lands) or still hang off another member of that same
 * dead run — the firebase parent that outlived the `sh` root, say. A number
 * handed to somebody else's LIVE stack has a live parent that this record has
 * never heard of, and it is left running.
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
 * The ownership a pid record still supports, given its age.
 *
 * The pids are only evidence while they are known to name the processes they
 * named at spawn: the record is never deleted, so a run days later reads the
 * last one, and by then the OS may have handed those numbers to anything. The
 * project id is not pid-based — a command line naming this project proves
 * itself at any age — so it survives an expiry.
 *
 * The ports ride with the pids: they are the map the recorded run bound, and
 * they are only ever read to settle ports those very pids just released.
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
 * @returns {number[]} rootPid plus every descendant, deduped.
 */
function collectDescendantPids(rootPid) {
  return [rootPid, ...descendantsOf(readProcessTable(), rootPid)];
}

class EmulatorCommand extends BaseCommand {
  async execute() {
    // Custom-server mode exports no Cloud Functions to emulate (#584)
    if (refuseWhenCustom(this.main.firebaseProjectPath, 'emulator')) return 1;
    if (refuseWhenToolsMissing(this.main.firebaseProjectPath, 'emulator', ['java', 'firebase'])) return 1;

    // The emulator IS the backend's dev leg under brand-root `omega dev`, so it
    // shares the dev-log lane with `omega serve` (they never run together — same
    // ports). The firebase CHILD keeps its own dist/emulator.log (#197).
    this.attachVerbLog('dev');

    this.log(chalk.cyan('\n  Starting Firebase emulator (keep-alive mode)...\n'));
    this.log(chalk.gray('  Emulator will stay running until you press Ctrl+C\n'));

    // Boot-time: seed the shared state file with whatever this emulator was
    // started with. Two flows are supported:
    //   - Recommended: start emulator without the flag, set TEST_EXTENDED_MODE
    //     on `npx omega test` instead. The test command writes the file; the
    //     emulator's function workers watch it and flip live.
    //   - Also supported: start emulator with TEST_EXTENDED_MODE=true. We
    //     write the file here as a boot default. Useful for inspecting the
    //     emulator before any tests fire. Note: the next `npx omega test`
    //     overwrites the file regardless of how the emulator booted.
    writeTestMode(this.main.firebaseProjectPath, captureSyncedEnv(process.env));

    // Show the standard warning if the emulator boots in extended mode.
    if (process.env.TEST_EXTENDED_MODE) {
      this.log(chalk.yellow.bold(`\n  ${EXTENDED_MODE_WARNING[0]}`));
      EXTENDED_MODE_WARNING.slice(1).forEach((line) => this.log(chalk.yellow(`  ${line}`)));
      this.log(chalk.gray(`  (Tip: you can also flip mode per-run by setting TEST_EXTENDED_MODE on \`npx omega test\`.)`));
      this.log('');
    }

    // One stop for the whole command: the watcher's and the stack's
    const stop = hearStop();
    const watcher = new WatchCommand(this.main).startBackground({ stop });

    // The watcher hangs off THIS process, not off the emulator child, so the pid
    // record's descendant walk from the emulator's root pid cannot see it — name
    // it for the record explicitly, or a run that dies without teardown leaves a
    // nodemon no later stop path can even name
    // ([#629](https://github.com/Omega-JS-Stack/omega/issues/629)).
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
      loadEnv(functionsDir);

      let config = {};
      let domain = '';
      if (hasOmegaConfig(functionsDir)) {
        config = loadConfig(functionsDir, 'backend').config;
        // A persona lives on the brand's HOST — the one derivation, shared with
        // the dev palette that signs in as one
        // ([#708](https://github.com/Omega-JS-Stack/omega/issues/708)). The
        // brand's contact address is a support inbox — often on the apex while
        // the site is a subdomain of it — so it shapes no persona identity.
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

    // dist/ is staged output (src/dist pillar): stage fresh (including
    // dist/public/ for hosting), then keep it fresh — the emulator watches
    // dist/ natively, so a re-stage IS the hot reload. The watcher belongs to
    // the boot ATTEMPT below, which dies with the emulator child it feeds.
    // The local lane's pin (#586): a boot nobody named an environment for is
    // `development`, so the composed dist/.env can never follow the shell.
    const environment = options?.environment || 'development';
    await this.ensureStaged({ environment });

    // N7 port allocation: firebase.json values (classic defaults) when free,
    // bump-if-taken — a second brand's stack relocates instead of the old
    // behavior of KILLING the incumbent. Explicit config `ports` pins never
    // bump (busy pin = hard error).
    const wanted = loadEmulatorPorts(projectDir);

    // HTTPS (the classic https://localhost:5002 contract, shared with `omega
    // serve` + web's `omega dev` via @omega.js/devkit/local-https): the PUBLIC
    // hosting port speaks TLS through the mkcert proxy; hosting itself moves
    // to an internal plain-http port. No mkcert → plain http on the classic
    // port, same fallback as serve.
    let httpsCerts = null;
    if (options?.https) {
      const { ensureLocalHttpsCerts, mkcertInstallHint } = require('@omega.js/devkit/local-https');
      httpsCerts = await ensureLocalHttpsCerts({
        certsDir: path.join(this.getTempPath(), 'certs'),
        log: (line) => this.log(chalk.gray(`  ${line}`)),
      });

      if (httpsCerts) {
        wanted.https = wanted.hosting;
        wanted.hosting = 5443;
      } else {
        this.log(chalk.yellow('  HTTPS disabled — could not obtain certificates.'));
        this.log(chalk.yellow(`  Install mkcert for trusted local HTTPS: ${mkcertInstallHint()}\n`));
      }
    }

    // Crash leftovers first, MACHINE-WIDE: a run that died without teardown
    // leaves java emulator grandchildren and functions workers squatting
    // FOREVER, and the port-driven reaper that used to stand here could only
    // ever see the ports THIS run wants and only what it could prove was this
    // project's. A hub on a bumped port, a legacy install's workers, another
    // brand's leftovers: all invisible, all still holding memory and ports. An
    // ORPHAN of the emulator family is nobody's, so it goes whatever project it
    // names ([#781](https://github.com/Omega-JS-Stack/omega/issues/781)). The
    // strict command-shape match is what survives of
    // [#293](https://github.com/Omega-JS-Stack/omega/issues/293): live stacks,
    // reload watchers and other users' processes are never candidates.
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
    // The stamp for THIS attempt, and the newest one owns the shared artifacts.
    // A first attempt's child can close LATE: after shutdown's SIGTERM/SIGKILL
    // races gave up on it, and after the retry published its own map. Both
    // attempts stamp the same process.pid, so the pid cannot tell them apart
    // ([#778](https://github.com/Omega-JS-Stack/omega/issues/778)).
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

    // Preflight: the allocator has relocated around every busy port it owns,
    // so anything still held is a port this run cannot move off. Report it now,
    // by name, instead of spawning a stack that never comes up and burning the
    // whole ready timeout first
    // ([#332](https://github.com/Omega-JS-Stack/omega/issues/332)).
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

    // Publish the resolved map: env for our own children (functions workers
    // inherit through the firebase spawn; URL getters read OMEGA_*_PORT) and
    // the ports file for sibling processes of this brand (`omega test`
    // against a running emulator, `omega dev`, the e2e harness).
    Object.assign(process.env, portsToEnv(emulatorPorts));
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
    if (process.env.TEST_EXTENDED_MODE) {
      EXTENDED_MODE_WARNING.forEach((line) => childLog.write(`${line}\n`));
      childLog.write('\n');
    }

    this.log(chalk.gray(`  Logs saving to: ${logPath}`));

    const { env, removeTemp } = stackEnv(emulatorPorts, { https: Boolean(httpsCerts), warn: (line) => this.logWarning(`  ${line}`) });
    const lostInCrash = portLostInCrash(projectDir);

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

    // Wire readiness detection into the stdout/stderr handlers.
    //
    // We watch for firebase-tools' explicit "All emulators ready!" line — that's the
    // signal that function discovery + load is complete and the runtime can serve HTTP.
    // Port-listening alone isn't enough: firebase-tools binds the functions socket
    // ~5-10s before user functions are actually loadable, so HTTP requests fail with
    // ECONNREFUSED / "fetch failed" if we proceed when only the port is open.
    let readyResolve;
    let readyReject;
    const readyPromise = new Promise((resolve, reject) => {
      readyResolve = resolve;
      readyReject = reject;
    });
    closed.catch(readyReject);
    let ready = false;
    const READY_MARKER = /All emulators ready/i;

    // The other end a boot can come to: firebase-tools failing to bind a port
    // the allocator handed it, because something took it in between (#778).
    // Read here rather than left to the ready timeout, so the retry starts in
    // the second the child gave up instead of three minutes later, and TAGGED,
    // so the caller retries this failure and no other.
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
      // The TLS proxy lives in THIS process — release the public port with
      // the stack (and drop any keep-alive sockets holding it open). Never
      // gated on the attempt: this handle is the attempt's OWN server, it can
      // reach no other attempt's proxy, and a retry that found this port still
      // held simply allocated around it. Skipping the close would strand the
      // port for the life of the CLI process (#778).
      if (httpsProxy) {
        httpsProxy.close();
        httpsProxy.closeAllConnections?.();
      }
      // Retract the published port map (clean shutdown). The resolved
      // firebase config is per-run scratch — remove it too.
      //
      // Both are shared BY NAME (one of each per project), and a retried boot
      // has already replaced both by the time a late first attempt closes:
      // retracting them here would unpublish the stack that is actually up and
      // delete the config it is running on. Only the attempt still in charge
      // cleans up (#778).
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
      // 0. Re-record the pid set while the tree is still attached. The boot
      // snapshot misses anything spawned since (function runtime workers come
      // and go), and once the parent is gone the descendants reparent to PID 1
      // — this is the last moment ownership is readable
      // ([#274](https://github.com/Omega-JS-Stack/omega/issues/274)).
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
        const left = await endStack(env.TMPDIR);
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

    // Race the readiness marker against a timeout. A boot that never comes
    // up has still spawned: the shell, firebase, and any jar it got as far as.
    // Throwing straight out of here left them running and handed the caller no
    // handle to stop them, so a failed boot takes the same stop path a normal
    // one does before it propagates
    // ([#304](https://github.com/Omega-JS-Stack/omega/issues/304)). The
    // timeout is env-tunable and defaults high enough to absorb a slow port
    // sweep ([#332](https://github.com/Omega-JS-Stack/omega/issues/332)).
    const readyTimeoutMs = resolveReadyTimeout(process.env.OMEGA_EMULATOR_READY_TIMEOUT);
    try {
      if (!await settlesWithin(readyPromise, readyTimeoutMs)) {
        throw new Error(`Emulator did not print "All emulators ready" within ${readyTimeoutMs}ms`);
      }
    } catch (error) {
      const held = await shutdown();
      // Below 128 no signal ended it. Its debug log names a port firebase-tools picked and lost; a java emulator
      // that cannot bind names none, so a port a stranger holds now this stack is down is the one it lost.
      const lost = error.exitCode > 0 && error.exitCode < 128 ? lostInCrash() ?? held[0] : undefined;
      throw lost ? tagLostPort(error, emulatorPorts, lost) : error;
    }

    // The stack is UP and every java emulator exists — record the pids now, so
    // the post-shutdown sweep can prove which orphans are its own instead of
    // signaling whatever holds a port
    // ([#274](https://github.com/Omega-JS-Stack/omega/issues/274)). Non-fatal:
    // without a record the sweep falls back to command-line proof and spares
    // anything it cannot place.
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
        env: { ...process.env, FORCE_COLOR: '1' },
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
   *
   * The set is read from the firebase config, never hard-coded: the resolved
   * map covers everything the allocator owns, and the config's own `emulators`
   * block covers anything it does not (an eventarc or tasks port a brand
   * declared), which is the half that cannot bump. A lenient read matches
   * loadPortPins(): an unreadable config means no extra ports, never a boot
   * failure on its own.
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

  /** The sweeps' one-process read (emulator-orphans.js), in this command's voice. */
  sweepReader(readProcess = readProcessRow) {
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
  describePortHolders(port, { listPids = listListeningPids, readCommand = (pid) => this.sweepReader()(pid)?.command || '' } = {}) {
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
      const config = loadConfig(functionsDir, 'backend').config;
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
      return loadConfig(functionsDir, 'backend').config.cloud?.config?.projectId || null;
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
   * Record the stack's pids while it is UP, so the post-shutdown sweep can
   * prove which orphans are its own
   * ([#274](https://github.com/Omega-JS-Stack/omega/issues/274)).
   *
   * The emulator child's descendants cover firebase-tools' own tree — the java
   * emulators and every functions runtime worker it forks. The background
   * watcher is the one member that hangs off the CLI process instead, so it is
   * named separately ([#629](https://github.com/Omega-JS-Stack/omega/issues/629)).
   * The resolved port map rides along: it is what the NEXT boot's stale reap
   * waits on after it takes these pids down, since a pid it killed names no
   * port of its own ([#730](https://github.com/Omega-JS-Stack/omega/issues/730)).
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
    const watcher = this.backgroundWatcherPid ? collectDescendantPids(this.backgroundWatcherPid) : [];
    const pids = [...new Set([...previous, ...collectDescendantPids(rootPid), ...watcher])];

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
   * Terminate the stack this run RECORDED, then prove its ports came back.
   *
   * The group signal in shutdown() reaches `sh`/firebase and its direct
   * children only: firebase-tools starts each java emulator in its OWN process
   * group, so the jars never see it, and they reparent to PID 1 the moment
   * their parent goes. A stop that escalates to SIGKILL (a firestore emulator
   * that does not finish its graceful stop inside the grace window) therefore
   * leaves the jars running, and the next brand's boot bumps around a squatter
   * that answers on the classic ports forever
   * ([#304](https://github.com/Omega-JS-Stack/omega/issues/304)). The pid
   * record written while the tree was still attached is the only surviving
   * link to them, so the stop path signals what it names, BY PID.
   *
   * Ownership stays proven per process — a recorded number whose live command
   * line is not emulator machinery is a recycled pid, never our jar — and the
   * port check only REPORTS: nothing is signaled for occupying a port
   * ([#274](https://github.com/Omega-JS-Stack/omega/issues/274)).
   *
   * The owned-orphan sweep runs BEFORE that check, because it can still free a
   * port: a jar the record never named (spawned after the last snapshot, then
   * reparented to PID 1) is the sweep's case, not the record's. Verifying
   * first spent the whole release window on a port the next step was about to
   * clear, then reported it as somebody else's.
   *
   * @param {object} emulatorPorts - This run's resolved port map.
   * @param {object} [options]
   * @param {boolean} [options.sweepShared] - Look at the shared hub/storage
   *   ports too (a defaults run owns them; a bumped run does not).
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
   * Terminate processes still listening on THIS RUN's emulator ports after
   * shutdown. Firebase-tools spawns Java emulators (Firestore, Database,
   * PubSub) that often survive SIGTERM/SIGKILL of the firebase node process.
   * This sweep runs AFTER the main child exits, so anything still on these
   * ports is orphaned.
   *
   * Ownership is PROVEN per process, never inferred from the port: the sweep
   * used to signal whatever was listening and took down another project's live
   * emulator on the shared hub/storage ports
   * ([#274](https://github.com/Omega-JS-Stack/omega/issues/274)). A port only
   * decides where to LOOK; isOwnedEmulatorProcess() decides what to signal.
   *
   * N7: the sweep takes the RESOLVED port map — no map → no sweep. The shared
   * hub (4400) + storage (9199) ports are looked at only on a defaults run
   * (`sweepShared`); on a bumped run they belong to the incumbent.
   * @param {object} emulatorPorts - This run's resolved port map.
   * @param {object} [options]
   * @param {boolean} [options.sweepShared] - Include the shared hub/storage ports.
   * @param {Function} [options.isFree] - Port probe (injectable).
   * @param {Function} [options.listPids] - Port to pid lookup (injectable).
   */
  async terminateOrphanedEmulatorProcesses(emulatorPorts, { sweepShared = true, isFree = isPortFree, listPids = listListeningPids } = {}) {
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
    await emulatorOrphans.reapMachineOrphans({
      graceMs: STOP_GRACE_MS,
      log: (message) => this.log(chalk.gray(`  ${message}`)),
      ...seams,
    });
  }

  /**
   * Pre-boot reap of a STALE pid record, by pid, before this boot overwrites it: it reaches a
   * dead run's member still hanging off another, the reload watcher say, which no orphan test does.
   * Two proofs: the ROOT pid is gone (a live or unreadable one means nobody's to reap), and each
   * LIVE row still reads as this project's machinery hanging off that dead run
   * (isReapableRecordedProcess), asked again before the force, since the OS hands numbers out again.
   * @param {{pids: number[], projectId: string|null, rootPid: number|null, ports: object}} ownership - The PREVIOUS record.
   * @param {object} [seams]
   * @param {Function} [seams.readProcess] - The one-process read (injectable).
   * @param {Function} [seams.kill] - The signal (injectable).
   * @param {Function} [seams.isFree] - Port probe for the settle wait (injectable).
   */
  async reapStaleRecordedProcesses(ownership, { readProcess = readProcessRow, kill = process.kill, isFree = isPortFree } = {}) {
    const rootPid = Number(ownership?.rootPid);

    // Staleness is proved BY the root, so a record that names no usable one
    // proves nothing — and an unprovable root is not a kill order. Read the
    // other way ("no root answering"), a record written without a rootPid over
    // a LIVE stack of this same project reads as pure leftovers and the reap
    // takes the running firebase parent with it.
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

      // Same race the port-driven reaper answers above: a SIGKILLed JVM holds
      // its listener for a moment after the process is gone, and the allocator
      // probes these very ports a few lines later. A reap here is BY PID, so
      // nothing says which port each one held — the record's own map is the
      // set, and the worst case is the release window spent on a port a live
      // neighbour took over, which the log names before the allocator bumps
      // around it. `https` is not in it: that port belonged to the dead run's
      // in-process TLS proxy, never to a jar this reap could take.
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
