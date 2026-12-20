/**
 * `omega dev` (brand root): ONE command boots the local stack: every selected
 * target's own `start` script (`omega dev` in a framework target: the website
 * dev server, the backend emulator suite), each spawned in its own target with
 * its own Node (web/backend pin different majors), output line-prefixed per
 * target, one Ctrl-C stopping everything. The boot order: one freshness sweep
 * for every lane, a manage cycle's boot lane, then the legs, backend first. The
 * flags and the default set: docs/shared/local-dev.md § Brand-root one command.
 */

// Libraries
const path = require('node:path');
const chalk = require('chalk').default;
const attachLogFile = require('@omega.js/devkit/attach-log-file');
const { findTarget } = require('@omega.js/devkit/omega-bin');
const { freshnessSweep, linkLocalPackages, resolveLinkedMonorepo, resolveMonorepoRoot, startMonorepoWatch } = require('@omega.js/devkit/local');
const { mkcertCaRootPem } = require('@omega.js/devkit/local-https');
const { missingMachineTools, machineToolLine } = require('@omega.js/devkit/machine-tools');
const { exitOnStop } = require('@omega.js/devkit/stop-signals');
const { startProgram } = require('@omega.js/devkit/start-program');
const { TARGET_TYPE_ROWS } = require('@omega.js/config');

// Local
const { runManage } = require('../manage.js');
const { resolveBrandRoot, loadBrand, discoverTargets } = require('../lib/brand.js');
const { NO_TARGETS_LINE } = require('../lib/default-targets.js');
const { assertFamilyVersions } = require('../lib/preflight.js');
const { targetScripts } = require('../lib/custom-target.js');
const { targetEnv } = require('../lib/target-env.js');
const { resolveTargetNode, nodeEnvFor } = require('../lib/node-version.js');
const { PICKER_FLAG, assertPickerFlags, assertKnownTargets, parseTargetTokens, buildForwardedFlags } = require('../lib/target-selection.js');

// Every target's dev leg is its own `start` script: `omega dev` in a framework
// target, the brand's own command in a custom one
const DEV_LEG = ['npm', 'run', 'start'];

// The flags this fan-out reads itself, beside the CONSUMED_KEYS every fan-out shares
const DEV_CONSUMED = ['all', 'full', 'local', 'execFn'];

/**
 * One leg's command line: the `start` script, then every flag the fan-out did
 * not consume after `--` (`--port=3001`, `--no-https` reach web's dev loop).
 *
 * @param {object} options - the parsed CLI options
 * @returns {string[]} the argv, its command first
 */
function devLeg(options) {
  const forwarded = buildForwardedFlags(options, DEV_CONSUMED);
  return forwarded.length > 0 ? [...DEV_LEG, '--', ...forwarded] : DEV_LEG;
}

// Booted without flags: the local web loop, the rows marked devDefault. Matched
// as target NAMES, so a brand that names its web target something else boots
// it with `--target=`.
const DEV_TARGETS = TARGET_TYPE_ROWS.filter((row) => row.devDefault).map((row) => row.id);

/**
 * Which legs boot for a given flag set. Whether a picked target has a `start`
 * script to run is the boot's question, not this one.
 * @param {object} input
 * @param {Array<{ name: string, target: string|null }>} input.available - the discovered targets ({ name, target: the TYPE })
 * @param {string[]} [input.custom] - the custom target names
 * @param {string} [input.target] - the --target= comma list: exact set to boot
 * @param {boolean} [input.all] - start every target with a dev leg
 * @returns {{ selected: string[] }}
 * @throws {Error} when a --target= token names no dev leg
 */
function selectDevTargets({ available, custom = [], target, all }) {
  const names = available.map((entry) => entry.name);
  const typeOf = new Map(available.map((entry) => [entry.name, entry.target]));

  // A token is a declared target NAME, never a type word: `--target=web` on a
  // brand whose web target is named `site` is a typo, not a silent skip. The
  // default set boots a custom target too, as part of the local stack.
  const legs = [...new Set([...names, ...custom])];
  const defaults = [...DEV_TARGETS, ...custom].filter((name) => names.includes(name));

  const tokens = parseTargetTokens(target);
  const requested = tokens.length > 0
    ? tokens
    : (all ? legs : defaults);

  // A token naming no leg STOPS the boot: booting the rest of the set
  // would serve a stack the human did not ask for.
  assertKnownTargets(requested.filter((name) => !legs.includes(name)), legs);

  // Backend first: it publishes the emulator port map the web leg reads. The
  // order is by TYPE, never by the word: a backend NAMED `api` still
  // boots ahead of the legs that read its ports.
  const backendFirst = (name) => (typeOf.get(name) === 'backend' ? -1 : 0);
  const selected = [...requested].sort((a, b) => backendFirst(a) - backendFirst(b));

  return { selected };
}

/**
 * Consecutive-duplicate collapser for ONE leg output stream.
 *
 * The Firebase emulator re-prints its infra lines once per function instance,
 * which buries the lines a human is watching for. Repeats are counted, and ONE
 * note prints when another line arrives or the stream ends (call `flush`).
 * Blank lines are exempt: a note would read louder than the blanks it replaced.
 * @returns {{ push: (line: string) => string[], flush: () => string[] }}
 */
function createLineDeduper() {
  let previous = null;
  let repeats = 0;

  const note = () => {
    const pending = repeats > 0 ? [`  (repeated ${repeats}×)`] : [];
    repeats = 0;
    return pending;
  };

  return {
    push(line) {
      if (line === previous && line.trim() !== '') {
        repeats += 1;
        return [];
      }
      const out = note();
      previous = line;
      out.push(line);
      return out;
    },
    flush() {
      previous = null;
      return note();
    },
  };
}

module.exports = async (options = {}) => {
  assertPickerFlags(options);

  const { env = process.env } = options;
  const brandRoot = resolveBrandRoot(process.cwd());
  if (!brandRoot) {
    console.error(chalk.red('✖ omega dev: no brand root found (looked for config/omega.json5 walking up from here)'));
    process.exit(1);
  }

  // A brand may declare no targets at all: nothing to boot is a clean answer
  const brand = loadBrand(brandRoot, { env });
  if (!brand.configError && brand.enabledTargets.length === 0) {
    console.log(NO_TARGETS_LINE);
    return;
  }

  // Tee the brand-level fan-out (the boot manage cycle AND every leg's
  // prefixed output) to <brandRoot>/logs/dev.log, its OWN file: sharing
  // logs/manage.log would truncate the last service walk's record, and the
  // two are read for different questions.
  attachLogFile(path.join(brandRoot, 'logs', 'dev.log'), { env });

  // A custom target joins the fan-out under its own NAME; like every
  // target, it boots only when its package.json declares a `start` script.
  const discovered = discoverTargets(brandRoot);

  // `--local` links the whole brand from the monorepo before anything reads what is installed,
  // so the monorepo watch below starts on the fresh link
  if (options.local) {
    const logger = { log: (line) => console.log(chalk.dim(`   ${line}`)), warn: (line) => console.log(chalk.yellow(`   ${line}`)) };
    await linkLocalPackages({ dir: brandRoot, monorepoRoot: resolveMonorepoRoot({ env }), logger, env });
  }

  // Lockstep, before any leg spawns: targets on different @omega.js versions
  // would serve two copies of the client and validate one omega.json5 with two
  // validators, and nothing downstream can see it.
  assertFamilyVersions({ brandRoot, targets: discovered });

  const targets = discovered.filter((entry) => entry.target || entry.custom);
  const custom = targets.filter((entry) => entry.custom).map((entry) => entry.name);

  // A --target= token is the target NAME, the one word every
  // brand-root verb takes, so the picker passes straight through: a token
  // that names nothing reaches the selector, which refuses it.
  const { selected: picked } = selectDevTargets({
    available: targets,
    custom,
    target: options[PICKER_FLAG],
    all: options.all,
  });

  console.log(chalk.bold(`🚀 omega dev: booting ${picked.join(' + ')} ${chalk.dim(`(${brandRoot})`)}`));
  if (!options[PICKER_FLAG] && !options.all) {
    console.log(chalk.dim('   default set is web + backend (`--target=`, `--all` pick it)'));
  }

  // Dist freshness is checked ONCE, for every lane, before any leg spawns. Each
  // leg's CLI checks itself too, but a heal runs `npm run prepare`, which PURGES
  // dist first: one leg's purge would be its sibling's MODULE_NOT_FOUND.
  const hosts = [];
  for (const name of picked) {
    const entry = targets.find((item) => item.name === name);
    const found = findTarget(entry.path);
    if (found && found.kind === 'framework') {
      hosts.push({ packageName: found.name, fromDir: found.dir });
    }
  }
  const sweep = await freshnessSweep({ hosts, env });
  if (sweep.healed.length > 0) {
    console.log(chalk.dim(`   ✔ rebuilt ${sweep.healed.join(', ')} before booting, so the legs start on a complete dist`));
  }
  if (sweep.staleLinked.length > 0) {
    // The monorepo watch owns those dists: the sweep printed what is
    // unbuilt and what to start; nothing boots on top of it.
    throw new Error(`omega dev: ${sweep.staleLinked.map((entry) => entry.packageName).join(', ')}: see above; nothing booted`);
  }
  if (sweep.healFailed.length > 0) {
    // The watch is down and the sweep's own rebuild broke: the sweep
    // printed the prepare to run by hand; no leg boots on a dist nobody built.
    throw new Error(`omega dev: ${sweep.healFailed.map((entry) => entry.packageName).join(', ')}: see above; nothing booted`);
  }

  // The shell as it was before the walk loads the brand's .env into `env`, and before
  // the walk's own headless switch below: what targetEnv starts every leg from.
  const shell = { ...env };

  // A brand-level edit reaches the targets through this walk alone: the boot lane
  // unless `--full`, and headless, so an ask steps aside instead of stalling. The
  // switch goes on the walk's `env` and is restored after it (docs/shared/local-dev.md).
  const priorNonInteractive = env.OMEGA_NON_INTERACTIVE;
  env.OMEGA_NON_INTERACTIVE = '1';
  let report;
  try {
    report = await runManage(brandRoot, { env, ...(options.full ? {} : { lane: 'boot' }) });
  } finally {
    if (priorNonInteractive === undefined) {
      delete env.OMEGA_NON_INTERACTIVE;
    } else {
      env.OMEGA_NON_INTERACTIVE = priorNonInteractive;
    }
  }
  if (report.hasErrors) {
    throw new Error('omega dev: the manage cycle reported errors: fix them (see the run summary above), then boot again');
  }

  if (!options.full) {
    console.log(chalk.dim('   ⚑ boot ran the local lane only; `npm run manage` runs the full setup (or `omega dev --full`)'));
  }

  // A linked brand has no src→dist rebuild without the monorepo's watch, so this
  // boot starts it, or reuses the one already running. AFTER the sweep on
  // purpose: the sweep's verdict depends on whether a watch holds the lock.
  const linkedMonorepo = resolveLinkedMonorepo(brandRoot);
  // Exit only when every leg is GONE: the backend leg's own teardown logs through
  // this process' pipes, and exiting under it cuts its sweep off mid-run
  const legs = [];
  const stop = exitOnStop(() => Promise.all(legs));
  const untilExit = new Promise(() => {});
  stop.asked.then(() => console.log(chalk.dim('\n⏹ omega dev: stopping all targets… (Ctrl-C again ends everything at once; the next boot clears what that leaves)')));
  if (linkedMonorepo) {
    const watch = startMonorepoWatch({ monorepoRoot: linkedMonorepo, stop, env, logger: { log: (line) => console.log(chalk.dim(`   ${line}`)) } });

    // A watch's prepare rewrites every package's dist, and a target booting into
    // that rewrite loads a half-written CLI. So the legs wait for the pass to
    // land, a fresh watch's first one and an already-running watch's alike.
    const outcome = await Promise.race([watch.ready, stop.asked]);
    if (stop.ask() !== null) return untilExit;
    if (outcome === 'ready') {
      console.log(chalk.dim(`   monorepo watch: ${watch.alreadyRunning ? 'nothing in flight' : 'initial prepare done'}`));
    }
  } else {
    console.log(chalk.dim('   ⚑ frameworks come from the registry, so there is no monorepo watch to run (a linked brand starts one here)'));
  }

  // The local certificate's root, resolved ONCE for every leg: a leg
  // that never speaks TLS ignores it, and this is verification rather than a
  // bypass, so Node prints no warning. A shell-set value wins verbatim.
  const caPem = shell.NODE_EXTRA_CA_CERTS || mkcertCaRootPem({ env });

  // A target missing a machine tool, or with no `start` script, has no dev leg:
  // it steps aside, loudly. Read after the manage cycle, which writes a fresh
  // target's scripts.
  const misses = missingMachineTools(picked.map((name) => {
    const entry = targets.find((item) => item.name === name);
    return { name, type: entry.target, projectType: entry.projectType };
  }), { execFn: options.execFn, env });
  const selected = picked.filter((name) => {
    const entry = targets.find((item) => item.name === name);
    const missed = misses.filter((miss) => miss.target === name);
    missed.forEach((miss) => console.log(chalk.yellow(`   ⊘ ${name}: ${machineToolLine(miss)}`)));
    if (missed.length > 0) return false;
    if (targetScripts(entry.path).start) return true;
    console.log(chalk.yellow(`   ⊘ ${name}: no \`start\` script in ${entry.dir}/package.json, no dev leg`));
    return false;
  });

  if (selected.length === 0) {
    console.error(chalk.red('✖ omega dev: nothing to boot (every selected target stepped aside, see above)'));
    process.exit(1);
  }

  const pad = Math.max(...selected.map((name) => name.length));
  const leg = devLeg(options);

  // One deduper per stream, so the legs never collapse against each other.
  // Terminal and file see the SAME collapsed stream: the tee patches this
  // process' writers, so there is one stream to dedup, not two.
  const forward = (stream, log, name) => {
    let buffer = '';
    const deduper = createLineDeduper();
    const emit = (lines) => lines.forEach((line) => log(`${chalk.dim(`[${name.padEnd(pad)}]`)} ${line}`));
    stream.on('data', (chunk) => {
      buffer += chunk.toString();
      const lines = buffer.split('\n');
      buffer = lines.pop();
      lines.forEach((line) => emit(deduper.push(line)));
    });
    stream.on('end', () => emit(deduper.flush()));
  };

  for (const name of selected) {
    const entry = targets.find((item) => item.name === name);
    const node = resolveTargetNode(entry.path, { env });
    if (node?.error) {
      console.log(chalk.yellow(`   ⚠ ${name}: ${node.error}, using the inherited node`));
    }

    console.log(chalk.dim(`   ${name.padEnd(pad)} → ${leg.join(' ')} in ${entry.dir}${node ? ` (node ${node.major})` : ''}`));

    const legEnv = targetEnv(entry, 'dev', { shell });
    const { child, closed } = startProgram(leg[0], leg.slice(1), {
      cwd: entry.path,
      stdio: ['ignore', 'pipe', 'pipe'],
      // Legs pipe their output — keep chalk colors when the parent's terminal
      // has them (the log tee strips ANSI either way)
      env: {
        ...legEnv,
        ...nodeEnvFor(node, { env: legEnv }),
        FORCE_COLOR: process.stdout.isTTY ? '1' : shell.FORCE_COLOR || '0',
        ...(caPem ? { NODE_EXTRA_CA_CERTS: caPem } : {}),
      },
      ownGroup: true,
      stop,
    });
    forward(child.stdout, console.log, name);
    forward(child.stderr, console.error, name);
    legs.push(closed.then(({ code, stopped }) => {
      if (stopped === null) console.error(chalk.red(`✖ ${name} exited (code ${code}): siblings stay up; Ctrl-C stops everything`));
    }, (error) => console.error(chalk.red(`✖ ${name} did not start: ${error.message}`))));
  }

  return untilExit;
};

module.exports.selectDevTargets = selectDevTargets;
module.exports.createLineDeduper = createLineDeduper;
module.exports.DEV_LEG = DEV_LEG;
