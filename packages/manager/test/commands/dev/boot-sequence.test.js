// `omega dev` (brand root) — target-selection rules plus the boot SEQUENCE
// (freshness sweep, manage cycle, then the target legs). The spawn plumbing is composition of
// tested pieces (discoverTargets, watch-all's forwarding pattern); the
// SELECTION is the behavior with rules worth pinning: default set,
// --target=/--all, unknown tokens, backend-first ordering.
const { describe, test, mkTmp, ownEnv, captureConsole, stubModule } = require('@omega.js/devkit/test');
const { setTimeout: delay } = require('node:timers/promises');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const jetpack = require('fs-jetpack');
const { EventEmitter } = require('node:events');
const childProcess = require('node:child_process');
const { CI_FLAGS } = require('@omega.js/devkit/ci');
const { loadEnv, reloadEnv, composeTargetEnv, recordBrand } = require('@omega.js/config');

// ─── Boot-sequence instrumentation ───────────────────────────────────────────
// Every boundary dev.js binds at load time (child_process.spawn, manage's
// runManage, devkit's freshnessSweep) is replaced BEFORE it is required, so
// their order is observable in-process without booting anything real.

const boot = [];
let manageReport = { hasErrors: false, results: {}, brand: {} };
// What the manage cycle does to the brand before it reports (the scripts step writes a fresh target's scripts)
let manageSideEffect = () => {};

// What OMEGA_NON_INTERACTIVE reads as at each boundary: '1' during the
// boot manage cycle, back to its prior value by the time a leg spawns.
const nonInteractiveAt = { manage: [], spawn: [], spawnEnv: [] };

// The env object the boot in hand was given, read by the spawn fake: the boot
// sets and restores its switch on that object
let runEnv = null;

// What FORCE_COLOR each leg is spawned with — the legs pipe, so chalk
// downstream reads this switch instead of a TTY.
const forceColorAt = [];

// Whether each leg was spawned into its OWN process group — shutdown
// signals the group, so a same-group leg would leak its grandchild.
const spawnDetached = [];

// The env every leg was spawned with, whole — the certificate trust
// asks whether a KEY is there at all, not only what it holds.
const legEnvs = [];

// What each boot cycle asks runManage for — the lane lives here
const manageOptions = [];

// The command line every leg was spawned with, by target dir
const legCommands = [];

// Every child the boot spawned, so a leg's output can be driven by hand
const spawned = [];

childProcess.spawn = (command, args, options) => {
  boot.push(`spawn:${path.basename(options.cwd)}`);
  // A LEG runs in a target; the watch child runs in the monorepo, so record
  // only what a leg carried.
  if (options.cwd !== linkedMonorepo) {
    nonInteractiveAt.spawn.push(runEnv.OMEGA_NON_INTERACTIVE);
    nonInteractiveAt.spawnEnv.push(options.env.OMEGA_NON_INTERACTIVE);
    forceColorAt.push(options.env.FORCE_COLOR);
    spawnDetached.push(options.detached);
    legEnvs.push(options.env);
    legCommands.push(`${path.basename(options.cwd)}: ${[command, ...args].join(' ')}`);
  }
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  // devkit's watch forwarder sets an encoding before reading; the legs do not.
  child.stdout.setEncoding = () => {};
  child.stderr.setEncoding = () => {};
  child.pid = 4242;
  spawned.push(child);
  return child;
};

// The hoisted freshness sweep: stubbed at its module boundary so its
// ORDER in the boot and the lane hosts it is handed are observable without a
// real linked dist on disk.
let sweepResult = { checked: [], healed: [], staleLinked: [], healFailed: [], failed: [] };
const sweepHosts = [];

// The monorepo the staged brand's @omega.js deps resolve into. Only the
// RESOLUTION is stubbed — the watch start below is devkit's real lock-aware
// function, spawning through the fake above, so the lock behavior is the real
// one and no watch ever runs.
let linkedMonorepo = null;
const realLocal = require('@omega.js/devkit/local');
stubModule(require.resolve('@omega.js/devkit/local'), {
  ...realLocal,
  freshnessSweep: ({ hosts }) => {
    boot.push(`sweep:${hosts.map((host) => host.packageName).join(',') || 'none'}`);
    sweepHosts.push(hosts);
    return sweepResult;
  },
  resolveLinkedMonorepo: () => linkedMonorepo,
  resolveMonorepoRoot: () => '/the/monorepo',
  linkLocalPackages: async ({ dir, monorepoRoot }) => {
    boot.push(`link:${dir}<-${monorepoRoot}`);
    return [];
  },
});

// The local certificate's root: the helper is stubbed at its module
// boundary so a leg's trust is observable on a host with no mkcert, and so the
// "resolved ONCE per boot" rule is countable.
let caRootPem = null;
let caRootPemCalls = 0;
stubModule(require.resolve('@omega.js/devkit/local-https'), {
  ...require('@omega.js/devkit/local-https'),
  mkcertCaRootPem: () => {
    caRootPemCalls += 1;
    return caRootPem;
  },
});

// The real cycle, for the cases about the .env load it does at the brand root. Its
// `migrations` service steps aside without its flag, so nothing else of the walk runs.
const { runManage: realRunManage } = require('../../../src/manage.js');
const realManageLoad = (brandRoot, env) => realRunManage(brandRoot, { lane: 'boot', service: 'migrations', env });

stubModule(require.resolve('../../../src/manage.js'), {
  runManage: async (startDir, { env, ...asked }) => {
    boot.push(`manage:${startDir}`);
    nonInteractiveAt.manage.push(env.OMEGA_NON_INTERACTIVE);
    manageOptions.push(asked);
    await manageSideEffect(startDir, env);
    return manageReport;
  },
});

// The machine registry is per-machine state: this file's fixtures write into a
// temp home, never the developer's ~/.omega.
require('../../lib/machine-floor.js');

const devCommand = require('../../../src/commands/dev.js');
const { STOP_SIGNALS } = require('@omega.js/devkit/stop-signals');
const { selectDevTargets, createLineDeduper } = devCommand;

// The selector takes DISCOVERED targets ({ name, target: the type }): the name
// is the picker word, the type is what orders the boot.
const ALL_TARGETS = ['web', 'backend', 'desktop', 'extension'].map((type) => ({ name: type, target: type }));
const named = (...pairs) => pairs.map(([name, target]) => ({ name, target }));

/** Stage a brand monorepo with a single web target. */
function stageBrand() {
  const root = mkTmp('omega-manager-dev-');

  fs.mkdirSync(path.join(root, 'config'), { recursive: true });
  fs.writeFileSync(path.join(root, 'config', 'omega.json5'), `{
  brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://fixture-brand.test' },
  targets: { web: { type: 'web' } },
}
`);

  const web = path.join(root, 'targets', 'web');
  fs.mkdirSync(web, { recursive: true });
  fs.writeFileSync(path.join(web, 'package.json'), JSON.stringify({
    name: 'fixture-web',
    private: true,
    dependencies: { '@omega.js/web': '*' }, // the target declares its framework, as every real one does
    scripts: { start: 'omega dev' },
  }));

  return root;
}

/**
 * Boot the dev command from `cwd`. It never resolves by design (it holds the
 * orchestrator alive while children run), so the run races a settle timer;
 * a rejection still surfaces. Each boot gets an env of its own.
 */
async function bootDev(cwd, { env = ownEnv(['OMEGA_NON_INTERACTIVE']), ...options } = {}) {
  const cwd0 = process.cwd();
  runEnv = env;
  process.chdir(cwd);
  try {
    return await Promise.race([
      devCommand({ execFn: require('../../lib/tool-probe.js').toolProbe(), ...options, env }), // every machine tool probe passes
      delay(250, 'running'),
    ]);
  } finally {
    process.chdir(cwd0);
  }
}

// ─── Quiet boot ───────────────────────────────────────────────────────

/** Clear the boot recorder and the env/options observations before a boot. */
function resetRecorders() {
  boot.length = 0;
  manageOptions.length = 0;
  forceColorAt.length = 0;
  legEnvs.length = 0;
  legCommands.length = 0;
  caRootPemCalls = 0;
  Object.values(nonInteractiveAt).forEach((seen) => { seen.length = 0; });
}

// ─── Hoisted freshness sweep ──────────────────────────────────────────

/**
 * Stage a brand with one target per type (web and backend by default), each
 * declaring its framework and the `start` script its scaffold writes. A type
 * listed in `withoutStart` declares no scripts; `custom` adds a custom target.
 */
function stageFanOutBrand({ types = ['web', 'backend'], withoutStart = [], custom = null } = {}) {
  const root = mkTmp('omega-manager-dev-');
  const targets = types.map((type) => `${type}: { type: '${type}' }`);
  if (custom) targets.push(`${custom}: { type: 'custom' }`);

  fs.mkdirSync(path.join(root, 'config'), { recursive: true });
  fs.writeFileSync(path.join(root, 'config', 'omega.json5'), `{
  brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://fixture-brand.test' },
  targets: { ${targets.join(', ')} },
}
`);

  for (const type of types) {
    const targetPath = path.join(root, 'targets', type);
    fs.mkdirSync(targetPath, { recursive: true });
    fs.writeFileSync(path.join(targetPath, 'package.json'), JSON.stringify({
      name: `fixture-${type}`,
      private: true,
      dependencies: { [`@omega.js/${type}`]: '*' },
      ...(withoutStart.includes(type) ? {} : { scripts: { start: 'omega dev' } }),
    }));
  }
  if (custom) {
    fs.mkdirSync(path.join(root, 'targets', custom), { recursive: true });
    fs.writeFileSync(path.join(root, 'targets', custom, 'package.json'), JSON.stringify({ name: `fixture-${custom}`, scripts: { start: 'node server.js' } }));
  }

  return root;
}

/** Clear the sweep recorders and put the result back to an all-fresh brand. */
function resetSweep() {
  sweepHosts.length = 0;
  sweepResult = { checked: [], healed: [], staleLinked: [], healFailed: [], failed: [] };
}

// ─── The monorepo watch as a session child ────────────────────────────

/** A monorepo-root-shaped temp dir the watch lock can live in. */
function stageMonorepo() {
  const root = mkTmp('omega-monorepo-');
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'omega', private: true }));
  return root;
}

/** Wait until spawned holds count children (the boot spawns them across ticks). */
async function waitForSpawn(t, count) {
  await t.waitFor(() => assert.ok(spawned.length >= count, `only ${spawned.length} of ${count} children spawned`), { timeout: 2000 });
  return spawned[count - 1];
}

/**
 * Say what a real watch says once its initial prepare has landed: the
 * roster line the count comes from, then every package's ready line.
 */
function reportWatchReady(child, packages) {
  child.stdout.emit('data', `Watching ${packages.length} packages (src→dist): ${packages.join(', ')}\n`);
  packages.forEach((name) => child.stdout.emit('data', `[${name}] [17:47:26] 'prepare-package': Ready for changes!\n`));
}

/**
 * Give the staged monorepo the log a running watch tees: the header
 * naming the pid that owns it, the roster the count comes from, then a ready
 * line for every package whose initial prepare has landed.
 */
function stageWatchLog(monorepo, { pid, packages, reported }) {
  const logPath = path.join(monorepo, '.temp', 'logs', 'watch-all.log');
  jetpack.write(logPath, `${[
    `# omega log — ${new Date().toISOString()} — pid=${pid}`,
    `Watching ${packages.length} packages (src→dist): ${packages.join(', ')}`,
    ...reported.map((name) => `[${name}] [02:00:00] 'prepare-package': Ready for changes!`),
  ].join('\n')}\n`);
  return logPath;
}

// ─── Leg output dedup ─────────────────────────────────────────────────

/** Feed a whole stream through one deduper, flush included; lines in → out. */
function dedupe(lines) {
  const deduper = createLineDeduper();
  return lines.flatMap((line) => deduper.push(line)).concat(deduper.flush());
}

const LOADED = 'i  functions: Loaded environment variables from .env.';

// ─── Leg color passthrough ────────────────────────────────────────────

/** Boot one leg with the parent's TTY state (and inherited switch) staged; reports what the leg got. */
async function forceColorForLeg({ isTTY, inherited }) {
  resetRecorders();
  manageReport = { hasErrors: false, results: {}, brand: {} };
  const root = stageBrand();

  const priorTTY = process.stdout.isTTY;
  process.stdout.isTTY = isTTY;

  try {
    await bootDev(root, { target: 'web', env: ownEnv({ FORCE_COLOR: inherited }) });
  } finally {
    process.stdout.isTTY = priorTTY;
  }

  return forceColorAt;
}

// ─── The local certificate's trust ────────────────────────────────────

/**
 * Boot with the mkcert helper's answer and the shell's own variable staged;
 * reports the env each leg was spawned with.
 */
async function bootWithCaPem({ pem, inherited, brandRoot }) {
  resetRecorders();
  manageReport = { hasErrors: false, results: {}, brand: {} };

  caRootPem = pem;

  try {
    await bootDev(brandRoot, { env: ownEnv({ NODE_EXTRA_CA_CERTS: inherited }) });
  } finally {
    caRootPem = null;
  }

  return legEnvs;
}

describe('dev', () => {
  test('default set is the local web loop — web + backend, GUI targets stay down', () => {
    const { selected } = selectDevTargets({ available: ALL_TARGETS });

    assert.deepStrictEqual(selected, ['backend', 'web'], 'backend boots first (publishes the port map)');
  });

  test('the boot order is by TYPE: a backend NAMED api still boots first', () => {
    const available = named(['site', 'web'], ['api', 'backend']);

    assert.deepStrictEqual(selectDevTargets({ available, target: 'site,api' }).selected, ['api', 'site'], 'the emulator publishes the port map the web leg reads, whatever it is called');
    assert.deepStrictEqual(selectDevTargets({ available, all: true }).selected, ['api', 'site']);
  });

  test('--target= is the exact set; --all boots every leg', () => {
    assert.deepStrictEqual(selectDevTargets({ available: ALL_TARGETS, target: 'web' }).selected, ['web']);
    assert.deepStrictEqual(selectDevTargets({ available: ALL_TARGETS, target: 'desktop,web' }).selected, ['desktop', 'web'], '--target= can opt GUI targets in — a GUI leg still needs naming');
    assert.deepStrictEqual(selectDevTargets({ available: ALL_TARGETS, all: true }).selected, ['backend', 'web', 'desktop', 'extension'], 'backend still first under --all');
  });

  test('a token naming no dev leg STOPS the boot — never a matched subset', () => {
    assert.throws(() => selectDevTargets({ available: named(['web', 'web']), target: 'web,mobile' }), (error) => {
        assert.strictEqual(error.refusal, true);
        assert.match(error.message, /Unknown --target token "mobile"/, 'no mobile dev leg exists (MAM parked)');
        assert.match(error.message, /this brand's targets are web/, 'the error names the legs this brand HAS');
        return true;
      });
  });

  // The vocabulary is the brand's declared NAMES, the same list `test`, `deploy`
  // and `update` take: a type word this brand never named is a typo, and
  // a typo stops the boot instead of quietly booting the rest.
  test('a type word that names no target in THIS brand is refused, not skipped', () => {
    assert.throws(() => selectDevTargets({ available: named(['web', 'web']), target: 'web,backend' }), (error) => {
        assert.strictEqual(error.refusal, true);
        assert.match(error.message, /Unknown --target token "backend"/);
        assert.match(error.message, /this brand's targets are web/);
        return true;
      });

    // A brand whose web target is NAMED site answers to `site`, never to `web`
    assert.deepStrictEqual(selectDevTargets({ available: named(['site', 'web']), target: 'site' }).selected, ['site']);
    assert.throws(() => selectDevTargets({ available: named(['site', 'web']), target: 'web' }), { message: /Unknown --target token "web"/ });
  });

  test('a web-only brand defaults to just web — no phantom backend leg', () => {
    const { selected } = selectDevTargets({ available: named(['web', 'web']) });

    assert.deepStrictEqual(selected, ['web'], 'the default set adapts to the brand instead of warning');
  });

  // --target= is the one picker: another is refused before anything boots,
  // never ignored and never aliased onto it
  test('--only and --except are REFUSED, naming --target=', async () => {
    const root = stageBrand();

    await assert.rejects((() => bootDev(root, { only: 'web' }))(), (error) => {
        assert.strictEqual(error.refusal, true, 'a refusal prints its message alone (no stack)');
        assert.match(error.message, /--only is retired: pick targets with --target=/);
        return true;
      });
    await assert.rejects((() => bootDev(root, { except: 'backend' }))(), { message: /--except is retired/ });
    await assert.rejects((() => bootDev(root, { target: 'mobile' }))(), { message: /Unknown --target token "mobile"/ });
  });

  // ─── Boot sequence ───────────────────────────────────────────────────────────
  test('boot opens with the manage cycle, THEN spawns the target legs — brand asset edits land on restart', async () => {
    boot.length = 0;
    manageReport = { hasErrors: false, results: {}, brand: {} };
    const root = stageBrand();

    const outcome = await bootDev(root, { target: 'web' });

    assert.strictEqual(outcome, 'running', 'the orchestrator stays alive after booting');
    assert.deepStrictEqual(boot, ['sweep:@omega.js/web', `manage:${root}`, 'spawn:web'], 'the full service walk runs against the brand root before any target leg starts');
  });

  test('a manage cycle with errors stops dev boot loudly — no target leg spawns', async () => {
    boot.length = 0;
    manageReport = { hasErrors: true, results: {}, brand: {} };
    const root = stageBrand();

    await assert.rejects((() => bootDev(root, { target: 'web' }))(), { message: /manage/i });
    assert.deepStrictEqual(boot, ['sweep:@omega.js/web', `manage:${root}`], 'nothing booted on top of a broken brand');
  });

  test('the boot manage cycle runs non-interactive — human gates skip instead of blocking the boot', async () => {
    resetRecorders();
    manageReport = { hasErrors: false, results: {}, brand: {} };
    const root = stageBrand();

    await bootDev(root, { target: 'web' });

    assert.deepStrictEqual(nonInteractiveAt.manage, ['1'], 'the boot walk runs under OMEGA_NON_INTERACTIVE — no console confirm, consent flow, or secret paste can stall it');
  });

  test('the non-interactive switch is restored before any leg spawns — the dev servers stay interactive', async () => {
    resetRecorders();
    manageReport = { hasErrors: false, results: {}, brand: {} };
    const root = stageBrand();

    const env = ownEnv(['OMEGA_NON_INTERACTIVE']);
    await bootDev(root, { target: 'web', env });

    assert.deepStrictEqual(boot, ['sweep:@omega.js/web', `manage:${root}`, 'spawn:web'], 'the boot still runs manage, then the leg');
    assert.deepStrictEqual(nonInteractiveAt.spawn, [undefined], 'the switch is off the run\'s env again by spawn time');
    assert.deepStrictEqual(nonInteractiveAt.spawnEnv, [undefined], "the leg's inherited env carries no switch");
    assert.strictEqual(env.OMEGA_NON_INTERACTIVE, undefined, 'and nothing leaks past the boot');
  });

  test('omega dev --local links the whole brand from the monorepo once, before the sweep and the legs', async () => {
    resetRecorders();
    manageReport = { hasErrors: false, results: {}, brand: {} };
    const root = stageBrand();

    await bootDev(root, { target: 'web', local: true });

    assert.deepStrictEqual(boot, [`link:${root}<-/the/monorepo`, 'sweep:@omega.js/web', `manage:${root}`, 'spawn:web']);
  });

  test('a clean report with pending human gates still boots the legs — pending is not an error', async () => {
    resetRecorders();
    manageReport = {
      hasErrors: false,
      brand: {},
      results: {
        cloud: {
          status: 'warned',
          output: { billing: { needsInteractive: 'pick a billing account' } },
        },
      },
    };
    const root = stageBrand();

    const outcome = await bootDev(root, { target: 'web' });

    assert.strictEqual(outcome, 'running');
    assert.deepStrictEqual(boot, ['sweep:@omega.js/web', `manage:${root}`, 'spawn:web'], "the summary's ⚑ pending list is the report — the stack boots regardless");
  });

  test('--target= takes the target NAME, the one token every brand-root verb takes', async () => {
    resetRecorders();
    manageReport = { hasErrors: false, results: {}, brand: {} };
    const root = stageBrand();

    const outcome = await bootDev(root, { target: 'web' });

    assert.strictEqual(outcome, 'running');
    assert.deepStrictEqual(boot, ['sweep:@omega.js/web', `manage:${root}`, 'spawn:web'], 'the name IS the folder, so one word picks the leg');
  });

  test('a pre-existing OMEGA_NON_INTERACTIVE survives the boot — the restore is not a blind delete', async () => {
    resetRecorders();
    manageReport = { hasErrors: false, results: {}, brand: {} };
    const root = stageBrand();

    const env = ownEnv({ OMEGA_NON_INTERACTIVE: '1' });
    await bootDev(root, { target: 'web', env });

    assert.deepStrictEqual(nonInteractiveAt.manage, ['1']);
    assert.strictEqual(env.OMEGA_NON_INTERACTIVE, '1', "the caller's own switch is put back, not dropped");
    assert.deepStrictEqual(nonInteractiveAt.spawnEnv, ['1'], 'so the legs inherit what the caller asked for');
  });

  // ─── Boot lane ────────────────────────────────────────────────────────
  test('the boot walks the LOCAL lane only, and says where the full setup lives', async (t) => {
    resetRecorders();
    manageReport = { hasErrors: false, results: {}, brand: {} };
    const root = stageBrand();

    const lines = captureConsole(t);
    await bootDev(root, { target: 'web' });
    const log = lines.join('\n');

    assert.deepStrictEqual(manageOptions, [{ lane: 'boot', wait: false }], 'the dev legs consume the local slice: neither a slow service nor a wait may hold the boot');
    assert.match(log, /npm run manage/, 'and the boot names the one command that runs the rest');
    assert.deepStrictEqual(boot, ['sweep:@omega.js/web', `manage:${root}`, 'spawn:web'], 'still manage, then the legs');
  });

  test('omega dev --full boots on the whole manage walk instead of the lane', async (t) => {
    resetRecorders();
    manageReport = { hasErrors: false, results: {}, brand: {} };
    const root = stageBrand();

    const lines = captureConsole(t);
    await bootDev(root, { target: 'web', full: true });
    const log = lines.join('\n');

    assert.deepStrictEqual(manageOptions, [{ wait: false }], 'no lane, so the full walk, and it waits for nothing either');
    assert.deepStrictEqual(nonInteractiveAt.manage, ['1'], 'and it is still quiet');
    assert.ok(!/local lane/.test(log), 'nothing to point at — this run WAS the full setup');
  });

  test('omega dev --full is declared boolean, so it never eats the next token', () => {
    const { BOOLEAN_FLAGS } = require('../../../src/cli-run.js');
    const { parseArgv } = require('@omega.js/devkit/argv');
    assert.ok(BOOLEAN_FLAGS.includes('full'), '--full takes no value, so it must be declared boolean');
    assert.deepStrictEqual(parseArgv(['dev', '--full', 'web'], { booleans: BOOLEAN_FLAGS })._, ['dev', 'web']);
  });

  test('omega manage --execute is declared boolean, so it never eats the next token', () => {
    const { BOOLEAN_FLAGS } = require('../../../src/cli-run.js');
    const { parseArgv } = require('@omega.js/devkit/argv');
    assert.ok(BOOLEAN_FLAGS.includes('execute'), '--execute takes no value, so it must be declared boolean');
    assert.deepStrictEqual(parseArgv(['manage', '--execute', 'users'], { booleans: BOOLEAN_FLAGS })._, ['manage', 'users']);
  });

  test('every target\'s dev leg is its own `npm run start`, whatever its kind', async () => {
    resetRecorders();
    resetSweep();
    manageReport = { hasErrors: false, results: {}, brand: {} };
    const root = stageFanOutBrand({ types: ['web', 'backend', 'desktop', 'extension'], custom: 'api' });

    const outcome = await bootDev(root, { all: true });

    assert.strictEqual(outcome, 'running');
    assert.deepStrictEqual([...legCommands].sort(), [
      'api: npm run start',
      'backend: npm run start',
      'desktop: npm run start',
      'extension: npm run start',
      'web: npm run start',
    ], 'one leg for every kind: the target\'s own start script');
    assert.strictEqual(legCommands[0], 'backend: npm run start', 'the backend still boots first');
  });

  test('every flag the fan-out does not consume reaches the leg after --, and --target stays the root\'s', async () => {
    resetRecorders();
    resetSweep();
    manageReport = { hasErrors: false, results: {}, brand: {} };
    const { BOOLEAN_FLAGS } = require('../../../src/cli-run.js');
    const { parseArgv } = require('@omega.js/devkit/argv');
    const root = stageFanOutBrand();

    await bootDev(root, parseArgv(['dev', '--target=web', '--port=3001', '--no-https'], { booleans: BOOLEAN_FLAGS }));

    assert.deepStrictEqual(legCommands, ['web: npm run start -- --port=3001 --no-https'], 'web\'s start hears its own flags as typed, never the picker');
  });

  test('omega dev --target=backend boots the backend\'s own dev leg: the root form of its serve', async () => {
    resetRecorders();
    resetSweep();
    manageReport = { hasErrors: false, results: {}, brand: {} };
    const { BOOLEAN_FLAGS } = require('../../../src/cli-run.js');
    const { parseArgv } = require('@omega.js/devkit/argv');
    const root = stageFanOutBrand();

    await bootDev(root, parseArgv(['dev', '--target=backend'], { booleans: BOOLEAN_FLAGS }));

    assert.deepStrictEqual(legCommands, ['backend: npm run start'], 'one leg, the backend\'s start (its omega dev, the emulator suite)');
  });

  test('a selected target with no `start` script is skipped loudly, and nothing spawns for it', async (t) => {
    resetRecorders();
    resetSweep();
    manageReport = { hasErrors: false, results: {}, brand: {} };
    const root = stageFanOutBrand({ withoutStart: ['backend'] });

    const lines = captureConsole(t);
    await bootDev(root);
    const log = lines.join('\n');

    assert.deepStrictEqual(legCommands, ['web: npm run start'], 'only the target with a start script boots');
    assert.match(log, /backend: no `start` script/, `the skip names the target and the missing script: ${log}`);
  });

  test('a fresh target gains its `start` script from the manage cycle and boots (onboard, then dev)', async () => {
    resetRecorders();
    resetSweep();
    manageReport = { hasErrors: false, results: {}, brand: {} };
    const root = stageFanOutBrand({ withoutStart: ['web', 'backend'] });
    manageSideEffect = (brandRoot) => {
      for (const type of ['web', 'backend']) {
        const manifestPath = path.join(brandRoot, 'targets', type, 'package.json');
        const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
        fs.writeFileSync(manifestPath, JSON.stringify({ ...manifest, scripts: { start: 'omega dev' } }));
      }
    };

    try {
      const outcome = await bootDev(root);

      assert.strictEqual(outcome, 'running');
      assert.deepStrictEqual(legCommands, ['backend: npm run start', 'web: npm run start'], 'both legs boot on the scripts the cycle wrote');
    } finally {
      manageSideEffect = () => {};
    }
  });

  test("a leg folds its own .env cascade: the manage cycle's brand load never rides into it as shell", async (t) => {
    resetRecorders();
    manageReport = { hasErrors: false, results: {}, brand: {} };
    const GA = 'GOOGLE_ANALYTICS_SECRET';
    const GA_WEB = 'GOOGLE_ANALYTICS_SECRET_WEB';
    const root = stageBrand();
    const parentRoot = mkTmp('omega-manager-dev-company-');
    jetpack.write(path.join(parentRoot, 'config', 'omega.json5'), `{ brand: { id: 'fold-co' }, company: { id: 'self' } }`);
    jetpack.write(path.join(parentRoot, 'company', '.env'), `${GA}="company-made-up"\n`);
    jetpack.write(path.join(root, 'config', 'omega.json5'), `{ brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://fixture-brand.test' }, company: { id: 'fold-co' }, targets: { web: { type: 'web' } } }`);
    jetpack.write(path.join(root, '.env'), `${GA_WEB}="brand-made-up"\nCHROME_CLIENT_ID="chrome-made-up"\n`);
    const env = ownEnv({ OMEGA_HOME: mkTmp('omega-manager-dev-home-'), OMEGA_NON_INTERACTIVE: undefined, [GA]: undefined, [GA_WEB]: undefined, CHROME_CLIENT_ID: undefined });
    recordBrand({ id: 'fold-co', root: parentRoot, name: 'Fold Co', url: 'https://fold-co.test' }, { env });

    manageSideEffect = realManageLoad;
    t.after(() => { manageSideEffect = () => {}; });

    await bootDev(root, { target: 'web', env });

    assert.strictEqual(env.CHROME_CLIENT_ID, 'chrome-made-up', "the cycle's load landed in its own env");
    const webDir = path.join(root, 'targets', 'web');
    const leg = { ...legEnvs[0] };
    loadEnv(webDir, { target: 'web', environment: 'development', env: leg });
    const composed = composeTargetEnv({ targetDir: webDir, target: 'web', environment: 'development', env });
    const held = (values) => ({ [GA]: values[GA], [GA_WEB]: values[GA_WEB], CHROME_CLIENT_ID: values.CHROME_CLIENT_ID });

    assert.deepStrictEqual(held(leg), held(composed.values), 'the leg holds what its artifact is composed from');

    jetpack.write(path.join(root, '.env'), `${GA_WEB}="brand-edited"\nCHROME_CLIENT_ID="chrome-made-up"\n`);
    reloadEnv(webDir, { target: 'web', environment: 'development', env: leg });

    assert.strictEqual(leg[GA], 'brand-edited', "a brand .env edit lands on the leg's reload");
  });

  test("a custom target's leg starts with every brand key, read for development: nothing in it can fold them", async (t) => {
    resetRecorders();
    resetSweep();
    manageReport = { hasErrors: false, results: {}, brand: {} };
    const names = ['CUSTOM_PROBE', 'CUSTOM_OVERLAY_PROBE', 'CHROME_CLIENT_ID'];
    const root = stageFanOutBrand({ types: ['web'], custom: 'api' });
    jetpack.write(path.join(root, '.env'), 'CUSTOM_PROBE="brand-made-up"\nCUSTOM_OVERLAY_PROBE="base-made-up"\nCHROME_CLIENT_ID="chrome-made-up"\n');
    jetpack.write(path.join(root, '.env.development'), 'CUSTOM_OVERLAY_PROBE="development-made-up"\n');
    jetpack.write(path.join(root, '.env.production'), 'CUSTOM_OVERLAY_PROBE="production-made-up"\n');
    const env = ownEnv({ OMEGA_HOME: mkTmp('omega-manager-dev-home-'), OMEGA_NON_INTERACTIVE: undefined, ...Object.fromEntries(names.map((name) => [name, undefined])) });
    manageSideEffect = realManageLoad;
    t.after(() => { manageSideEffect = () => {}; });

    await bootDev(root, { env });

    const held = Object.fromEntries(legCommands.map((line, index) => [line.split(':')[0], names.map((name) => legEnvs[index][name])]));
    assert.deepStrictEqual(held, {
      web: [undefined, undefined, undefined],
      api: ['brand-made-up', 'development-made-up', 'chrome-made-up'],
    }, 'the framework leg folds for itself; the custom leg has been folded for');
  });

  test('the freshness sweep runs ONCE, before the manage cycle and before any leg spawns', async () => {
    resetRecorders();
    resetSweep();
    manageReport = { hasErrors: false, results: {}, brand: {} };
    const root = stageFanOutBrand();

    await bootDev(root);

    assert.deepStrictEqual(boot, [
      'sweep:@omega.js/backend,@omega.js/web',
      `manage:${root}`,
      'spawn:backend',
      'spawn:web',
    ], 'one check pass covers every lane — a lane that rebuilds after the fan-out purges a sibling\'s dispatcher');
    assert.strictEqual(sweepHosts.length, 1, 'ONE sweep, not one per lane');
  });

  test('the sweep is handed each selected lane\'s framework host, resolved from its target', async () => {
    resetRecorders();
    resetSweep();
    manageReport = { hasErrors: false, results: {}, brand: {} };
    const root = stageFanOutBrand();

    await bootDev(root);

    assert.deepStrictEqual(sweepHosts[0], [
      { packageName: '@omega.js/backend', fromDir: path.join(root, 'targets', 'backend') },
      { packageName: '@omega.js/web', fromDir: path.join(root, 'targets', 'web') },
    ], 'each host resolves from the target that declares it — the same chain the lane itself would walk');
  });

  test('a lane whose framework is unpicked is not swept — --target= narrows the pass too', async () => {
    resetRecorders();
    resetSweep();
    manageReport = { hasErrors: false, results: {}, brand: {} };
    const root = stageFanOutBrand();

    await bootDev(root, { target: 'web' });

    assert.deepStrictEqual(sweepHosts[0].map((host) => host.packageName), ['@omega.js/web']);
  });

  test('a stale monorepo-linked dist stops the boot before the manage cycle — nothing spawns', async () => {
    resetRecorders();
    resetSweep();
    manageReport = { hasErrors: false, results: {}, brand: {} };
    sweepResult = {
      checked: [],
      healed: [],
      staleLinked: [{ packageName: '@omega.js/web', reason: 'dist/ is missing' }],
      healFailed: [],
      failed: [],
    };
    const root = stageFanOutBrand();

    await assert.rejects((() => bootDev(root, { target: 'web' }))(), { message: /@omega\.js\/web/ });
    assert.deepStrictEqual(boot, ['sweep:@omega.js/web'], 'the watch owns that dist — half-booting the stack on it is what the loud stop prevents');
  });

  test('a monorepo-linked dist whose sweep heal FAILED stops the boot too', async () => {
    resetRecorders();
    resetSweep();
    manageReport = { hasErrors: false, results: {}, brand: {} };
    sweepResult = {
      checked: [],
      healed: [],
      staleLinked: [],
      healFailed: [{ packageName: '@omega.js/web', reason: 'dist/ is missing' }],
      failed: [],
    };
    const root = stageFanOutBrand();

    await assert.rejects((() => bootDev(root, { target: 'web' }))(), { message: /@omega\.js\/web/ });
    assert.deepStrictEqual(boot, ['sweep:@omega.js/web'], 'with the watch down and the rebuild broken, no leg boots on that dist');
  });

  test('a heal before the fan-out is announced, so the boot pause has a reason', async (t) => {
    resetRecorders();
    resetSweep();
    manageReport = { hasErrors: false, results: {}, brand: {} };
    sweepResult = { checked: [], healed: ['@omega.js/web'], staleLinked: [], healFailed: [], failed: [] };
    const root = stageFanOutBrand();

    const lines = captureConsole(t);
    await bootDev(root, { target: 'web' });

    assert.match(lines.join('\n'), /@omega\.js\/web/);
  });

  test('a locally-linked brand boots the monorepo watch, after the manage cycle, before the legs', async (t) => {
    resetRecorders();
    resetSweep();
    spawned.length = 0;
    manageReport = { hasErrors: false, results: {}, brand: {} };
    const root = stageFanOutBrand();
    const monorepo = stageMonorepo();
    linkedMonorepo = monorepo;

    try {
      const booting = bootDev(root);
      const watchChild = await waitForSpawn(t, 1);

      // a fresh watch rewrites every dist in its initial prepare pass, so
      // the legs stay down until it reports ready — a leg booting into that
      // rewrite loads a half-written CLI.
      assert.deepStrictEqual(boot, [
        'sweep:@omega.js/backend,@omega.js/web',
        `manage:${root}`,
        `spawn:${path.basename(monorepo)}`,
      ], 'no leg boots while the watch is still preparing');

      reportWatchReady(watchChild, ['backend', 'web']);
      await booting;

      assert.deepStrictEqual(boot, [
        'sweep:@omega.js/backend,@omega.js/web',
        `manage:${root}`,
        `spawn:${path.basename(monorepo)}`,
        'spawn:backend',
        'spawn:web',
      ], 'the watch starts after the sweep has settled every dist, and before any leg reads one');
      assert.strictEqual(spawned.length, 3, 'ONE watch child, plus the two legs');
    } finally {
      linkedMonorepo = null;
    }
  });

  test('a watch already running is reused, never doubled', async () => {
    resetRecorders();
    resetSweep();
    manageReport = { hasErrors: false, results: {}, brand: {} };
    const root = stageFanOutBrand();
    const monorepo = stageMonorepo();
    linkedMonorepo = monorepo;
    realLocal.acquireWatchLock(monorepo); // held by a live process — this one

    try {
      await bootDev(root);

      assert.deepStrictEqual(boot, [
        'sweep:@omega.js/backend,@omega.js/web',
        `manage:${root}`,
        'spawn:backend',
        'spawn:web',
      ], 'the lock says a watch is already on the job — the legs boot, nothing else spawns');
    } finally {
      realLocal.releaseWatchLock(monorepo);
      linkedMonorepo = null;
    }
  });

  test('an already-running watch mid-prepare still holds the legs: the boot reads its log', async (t) => {
    resetRecorders();
    resetSweep();
    spawned.length = 0;
    manageReport = { hasErrors: false, results: {}, brand: {} };
    const root = stageFanOutBrand();
    const monorepo = stageMonorepo();
    linkedMonorepo = monorepo;
    realLocal.acquireWatchLock(monorepo); // held by a live process — this one
    const logPath = stageWatchLog(monorepo, { pid: process.pid, packages: ['backend', 'web'], reported: ['backend'] });

    try {
      await bootDev(root);

      // The root watch is already up, so the boot never spawns one. It still waits:
      // without that, a leg requires a dist the watch is mid-purge on.
      assert.deepStrictEqual(boot, [
        'sweep:@omega.js/backend,@omega.js/web',
        `manage:${root}`,
      ], 'web has not reported — no leg boots on a dist the running watch is still writing');

      fs.appendFileSync(logPath, `[web] [02:00:01] 'prepare-package': Ready for changes!\n`);
      await waitForSpawn(t, 2);

      assert.deepStrictEqual(boot, [
        'sweep:@omega.js/backend,@omega.js/web',
        `manage:${root}`,
        'spawn:backend',
        'spawn:web',
      ], 'the pass landed in the log — the legs boot, and nothing extra spawned');
    } finally {
      realLocal.releaseWatchLock(monorepo);
      linkedMonorepo = null;
    }
  });

  test('a long-idle watch costs the boot nothing — its log says every package reported', async () => {
    resetRecorders();
    resetSweep();
    spawned.length = 0;
    manageReport = { hasErrors: false, results: {}, brand: {} };
    const root = stageFanOutBrand();
    const monorepo = stageMonorepo();
    linkedMonorepo = monorepo;
    realLocal.acquireWatchLock(monorepo); // held by a live process — this one
    stageWatchLog(monorepo, { pid: process.pid, packages: ['backend', 'web'], reported: ['backend', 'web'] });

    try {
      await bootDev(root);

      assert.deepStrictEqual(boot, [
        'sweep:@omega.js/backend,@omega.js/web',
        `manage:${root}`,
        'spawn:backend',
        'spawn:web',
      ], 'nothing is in flight — the gate reads the log and lets the boot straight through');
    } finally {
      realLocal.releaseWatchLock(monorepo);
      linkedMonorepo = null;
    }
  });

  test('a registry-installed brand spawns no watch, and says so once', async (t) => {
    resetRecorders();
    resetSweep();
    manageReport = { hasErrors: false, results: {}, brand: {} };
    const root = stageFanOutBrand();

    const lines = captureConsole(t);
    await bootDev(root);
    const log = lines.join('\n');

    assert.deepStrictEqual(boot, [
      'sweep:@omega.js/backend,@omega.js/web',
      `manage:${root}`,
      'spawn:backend',
      'spawn:web',
    ], 'nothing to watch — the frameworks came from the registry');
    assert.match(log, /registry/, 'the skip is stated, not silent');
    assert.strictEqual(log.match(/registry/g).length, 1, 'one line, not one per target');
  });

  test('consecutive duplicates collapse to the first line plus one count note', () => {
    assert.deepStrictEqual(dedupe([LOADED, LOADED, LOADED, LOADED, '✔  functions: emulator started']), [LOADED, '  (repeated 3×)', '✔  functions: emulator started'], 'the emulator re-prints its infra lines once per function instance — a human reads them once');
  });

  test('the rule is consecutive duplicates, not a list of known noisy lines', () => {
    assert.deepStrictEqual(dedupe(['[watch] rebuilding…', '[watch] rebuilding…', 'done']), ['[watch] rebuilding…', '  (repeated 1×)', 'done']);
  });

  test('a line that comes back later is not a duplicate — only runs collapse', () => {
    assert.deepStrictEqual(dedupe(['A', 'B', 'A']), ['A', 'B', 'A']);
  });

  test('the pending count surfaces at end of stream — a leg that goes quiet never eats it', () => {
    assert.deepStrictEqual(dedupe(['A', 'A', 'A']), ['A', '  (repeated 2×)']);
  });

  test('blank lines pass through — a note in place of them reads louder than they do', () => {
    assert.deepStrictEqual(dedupe(['', '', 'A']), ['', '', 'A']);
  });

  test('each stream carries its own run — legs never dedup against each other', () => {
    const backend = createLineDeduper();
    const web = createLineDeduper();

    assert.deepStrictEqual(backend.push(LOADED), [LOADED]);
    assert.deepStrictEqual(web.push(LOADED), [LOADED], "the sibling leg still prints its own first line");
  });

  test('the booted leg prints the collapsed stream: the chatter lands once, then the count', async (t) => {
    resetRecorders();
    spawned.length = 0;
    manageReport = { hasErrors: false, results: {}, brand: {} };
    const root = stageBrand();

    const lines = captureConsole(t);
    await bootDev(root, { target: 'web' });
    spawned[0].stdout.emit('data', Buffer.from(`${LOADED}\n${LOADED}\n${LOADED}\n✔  ready\n`));
    const log = lines.join('\n');

    assert.strictEqual((log.match(/Loaded environment variables/g) || []).length, 1, 'the repeated infra line reaches the terminal exactly once');
    assert.match(log, /\(repeated 2×\)/, 'and the repeats are counted, not silently dropped');
    assert.match(log, /\[web\] ✔  ready/, 'the leg prefix still rides every line');
  });

  test('a leg booted from a terminal carries FORCE_COLOR — piped stdio would strip chalk at the source', async () => {
    assert.deepStrictEqual(await forceColorForLeg({ isTTY: true }), ['1'], 'the leg pipes to the orchestrator, so chalk downstream reads the switch instead of a TTY it will never see');
  });

  test('no terminal, no forced color — and a caller that asked for it still wins', async () => {
    assert.deepStrictEqual(await forceColorForLeg({ isTTY: false }), ['0'], 'nothing is painting for — a runner\'s capture stays plain');
    assert.deepStrictEqual(await forceColorForLeg({ isTTY: false, inherited: '1' }), ['1'], "the caller's own switch passes straight through");
  });

  test('every leg trusts the local certificate — one CAROOT lookup, handed to all of them', async () => {
    const envs = await bootWithCaPem({ pem: '/fixture/mkcert/rootCA.pem', brandRoot: stageFanOutBrand() });

    assert.deepStrictEqual(envs.map((env) => env.NODE_EXTRA_CA_CERTS), ['/fixture/mkcert/rootCA.pem', '/fixture/mkcert/rootCA.pem'], "a brand's own leg calling the public https port VERIFIES the mkcert certificate instead of reaching for the proxy's internal port");
    assert.strictEqual(caRootPemCalls, 1, 'resolved once before the leg loop, not per leg');
  });

  test('a shell-set NODE_EXTRA_CA_CERTS wins verbatim — the boot never overwrites a trust the caller chose', async () => {
    const envs = await bootWithCaPem({ pem: '/fixture/mkcert/rootCA.pem', inherited: '/corp/bundle.pem', brandRoot: stageBrand() });

    assert.deepStrictEqual(envs.map((env) => env.NODE_EXTRA_CA_CERTS), ['/corp/bundle.pem']);
  });

  test('no mkcert on the host → the key is ABSENT, never an empty path Node would fail to read', async () => {
    const envs = await bootWithCaPem({ pem: null, brandRoot: stageBrand() });

    assert.strictEqual('NODE_EXTRA_CA_CERTS' in envs[0], false);
  });

  test("a leg starts on the PATH the boot was given, whatever Node the target's .nvmrc names", async (t) => {
    resetRecorders();
    manageReport = { hasErrors: false, results: {}, brand: {} };
    const root = stageBrand();
    jetpack.write(path.join(root, 'targets', 'web', '.nvmrc'), 'v97/*\n');
    const given = [mkTmp('omega-manager-dev-path-'), process.env.PATH].join(path.delimiter);

    const lines = captureConsole(t);
    await bootDev(root, { target: 'web', env: ownEnv({ PATH: given, NVM_DIR: mkTmp('omega-manager-dev-nvm-'), OMEGA_NON_INTERACTIVE: undefined }) });

    assert.deepStrictEqual(legCommands, ['web: npm run start']);
    assert.strictEqual(legEnvs[0].PATH === given, true, 'the leg finds its programs where the boot does');
    assert.deepStrictEqual(lines.filter((line) => /\bnode v?\d|nvm/i.test(line)), [], 'the boot looks for no other Node');
  });

  // ─── Verb log ───────────────────────────────────────────────────
  test('boot tees the brand-level fan-out to <brandRoot>/logs/dev.log, ANSI stripped', async () => {
    boot.length = 0;
    manageReport = { hasErrors: false, results: {}, brand: {} };
    const root = stageBrand();

    // The tee declines under a runner by design; this asserts what it does when
    // it does not decline, so the signal is lifted for the duration.
    const restoreTee = require('@omega.js/devkit/attach-log-file').mark();
    try {
      await bootDev(root, { target: 'web', env: ownEnv(CI_FLAGS) });
    } finally {
      // dev() never returns, so nothing else would restore the writers.
      restoreTee();
    }

    const contents = fs.readFileSync(path.join(root, 'logs', 'dev.log'), 'utf8');
    assert.match(contents, /omega dev: booting web/, "the boot banner is in the brand's dev log");
    assert.ok(!contents.includes('\x1B['), 'the file is ANSI-free');
    assert.ok(!fs.existsSync(path.join(root, 'logs', 'manage.log')), 'manage.log stays the service walk\'s record — a boot never truncates it');
  });

  // ─── Shutdown signals the whole chain ─────────────────────────────────
  test('legs spawn detached — each leg owns its process group, so shutdown can reach the grandchild', async () => {
    boot.length = 0;
    spawnDetached.length = 0;
    manageReport = { hasErrors: false, results: {}, brand: {} };
    const root = stageBrand();

    await bootDev(root, { target: 'web' });

    assert.deepStrictEqual(spawnDetached, [true], 'a leg is a chain (npm → the real server); a same-group leg leaks the grandchild on a programmatic stop');
  });

  test('the boot registers the ONE stop-signal list — a closed terminal (SIGHUP) unwinds the legs too', async () => {
    boot.length = 0;
    manageReport = { hasErrors: false, results: {}, brand: {} };
    const root = stageBrand();

    // A signal with no listener is not a shutdown: node kills the orchestrator
    // outright, and the detached legs orphan with the emulator tree behind them.
    // So the diff is per signal, over devkit's list, never a subset typed here.
    const before = Object.fromEntries(STOP_SIGNALS.map((signal) => [signal, process.listeners(signal)]));
    const added = {};

    await bootDev(root, { target: 'web' });

    try {
      STOP_SIGNALS.forEach((signal) => {
        added[signal] = process.listeners(signal).filter((fn) => !before[signal].includes(fn));

        assert.strictEqual(added[signal].length, 1, `${signal} must reach the orchestrator's shutdown, or the run dies with its legs still up`);
      });
    } finally {
      // This process outlives the case; a handler left behind would answer for
      // every case after it.
      STOP_SIGNALS.forEach((signal) => (added[signal] || []).forEach((fn) => process.removeListener(signal, fn)));
    }
  });

  // ─── The lockstep gate ────────────────────────────────────────────────
  test('a drifted @omega.js version REFUSES the boot before anything runs — no sweep, no manage, no leg', async () => {
    boot.length = 0;
    manageReport = { hasErrors: false, results: {}, brand: {} };
    const root = stageBrand();

    // The target's installed framework is a release behind the manager: what
    // `omega update` exists to fix, and what nothing downstream can see
    const installed = path.join(root, 'targets', 'web', 'node_modules', '@omega.js', 'web');
    fs.mkdirSync(installed, { recursive: true });
    fs.writeFileSync(path.join(installed, 'package.json'), JSON.stringify({ name: '@omega.js/web', version: '0.0.1' }));

    await assert.rejects((() => bootDev(root, { target: 'web' }))(), (error) => {
        assert.strictEqual(error.refusal, true, 'a refusal prints its message alone');
        assert.match(error.message, /@omega\.js\/web 0\.0\.1/);
        assert.match(error.message, /fix: run `omega update` at the brand root/);
        return true;
      });

    assert.deepStrictEqual(boot, [], 'the gate is the FIRST thing the boot does — the sweep never even ran');
  });
});
