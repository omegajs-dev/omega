/**
 * Brand-root `omega deploy` fan-out: real execution over a
 * staged fixture brand: fake framework packages whose `omega` bins record
 * every invocation (cwd + argv) to a log, so ordering (backend FIRST), flag
 * forwarding, filtering, and the stop-on-failure bail are asserted from what
 * actually got spawned.
 */
const { describe, test, mkTmp, writeTree, ownEnv, applyEnv, captureConsole, stubModule, withOrigin } = require('@omega.js/devkit/test');
const { CI_FLAGS } = require('@omega.js/devkit/ci');
const { NO_REGISTRY } = require('@omega.js/devkit/test/loopback-registry');
const { recordTools, NO_RECORDED_TOOLS } = require('@omega.js/devkit/test/recorded-tools');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const jetpack = require('fs-jetpack');
const { stripVTControlCharacters } = require('node:util');

// ─── The walks a deploy starts ────────────────────────────────────────
// manage's own runner, stubbed HERE so the ORDER, lane first, then the targets, shows in
// the call log the fake framework bins write to, and no walk ever touches a fixture brand.
// A walk of one service is logged under that service's name.
const manageCalls = [];
let manageReport = { hasErrors: false, results: {}, brand: {} };
// What the walk does to the env it is handed before it reports (a case's brand .env load)
let manageSideEffect = () => {};

// The real walk, for the cases about the .env load it does at the brand root. Its
// `migrations` service steps aside without its flag, so nothing else of the walk runs.
const { runManage: realRunManage } = require('../../src/manage.js');
const realManageLoad = (brandRoot, env) => realRunManage(brandRoot, { service: 'migrations', env });

stubModule(require.resolve('../../src/manage.js'), {
  runManage: async (startDir, options) => {
    manageCalls.push({ startDir, options });
    await manageSideEffect(startDir, options.env);
    fs.appendFileSync(path.join(startDir, 'calls.log'), `${JSON.stringify({ name: options.service ?? 'delivery-lane', cwd: startDir, argv: [] })}\n`);
    return typeof manageReport === 'function' ? manageReport(options) : manageReport;
  },
});

// ─── The root's ONE delivery ────────────────────────────────────
// devkit's real `deliverLane`, driven through its own `steps` seam so the fixture records
// what the root was asked to check, compose and push instead of reaching GitHub.
// Everything else in that module stays the real thing.
const devkitDeployPath = require.resolve('@omega.js/devkit/deploy');
const realDevkitDeploy = require(devkitDeployPath);

const pushes = [];
const refWaits = [];
const composes = [];
const stops = [];

// Every brand takes the ONE lane now, so every case here runs a delivery
// and the delivery resolves a token: the fixture's, never the machine's `gh`
// session.
applyEnv({ GH_TOKEN: 'fixture-token' });

// Recorded in the call log too, so WHEN a delivery happened is asserted in the
// same sequence the spawns are: every target's scaffold composes its workflow
// into the brand root, and the push is what carries those files to the runner.
function recordStep(name, brandRoot) {
  fs.appendFileSync(path.join(brandRoot, 'calls.log'), `${JSON.stringify({ name, cwd: brandRoot, argv: [] })}\n`);
}

const laneSteps = {
  // The registry lane's lockfile gate runs first in the ONE delivery;
  // devkit's own tests hold its verdicts, so here it only says WHEN it ran.
  lockfile: (options) => recordStep('lockfile-gate', options.root),
  defaultBranch: async () => 'main',
  behind: (options) => {
    stops.push(options.stop);
    recordStep('behind-check', options.cwd);
  },
  // The ONE write a deploy makes to the default branch: the composed
  // workflows, and only when they differ.
  workflows: async (options) => {
    composes.push(options);
    recordStep('compose-workflows', options.brandRoot);
    return { pushed: [], sha: null };
  },
  stage: async () => ({ staged: [], restore: async () => {} }),
  push: (options) => {
    pushes.push(options);
    recordStep('snapshot-push', options.brandRoot);
    return 'sha1234567890abcdef';
  },
  // The ref the whole run dispatches against has to RESOLVE to that push before
  // a single target is spawned. The step knows the repo, not the folder,
  // so the push it follows is what says where this fixture's log lives.
  waitRef: async (options) => {
    refWaits.push(options);
    recordStep('snapshot-wait-ref', pushes[pushes.length - 1].brandRoot);
  },
};

stubModule(devkitDeployPath, {
  ...realDevkitDeploy,
  resolveDeployLane: ({ dir }) => ({
    mode: 'snapshot',
    ref: 'omega-deploy',
    // The fixture brand is its OWN repo's toplevel, which is the brand shape
    // the behind check applies to.
    nested: false,
    linked: false,
    repo: true,
    // A target dir is <brand>/targets/<name>
    brandRoot: path.resolve(dir, '..', '..'),
  }),
  deliverLane: (options) => realDevkitDeploy.deliverLane({ ...options, steps: laneSteps }),
});

// The machine registry is per-machine state: this file's fixtures write into a
// temp home, never the developer's ~/.omega.
require('../lib/machine-floor.js');

/** An env of a run's own, whose GitHub, asked for the repo's secrets, answers as `gh` says, by default that it holds none. */
const deployEnv = (vars, gh = { 'secret list': { stdout: '[]' } }) => ownEnv({ PATH: recordTools({ gh }).env.PATH, ...vars });

const { DOMAIN, ZONE, fakeApi, requestRules, cloudflareFetch, forbidden, serverError } = require('../lib/edge-fixture.js');
const { ruleOf, apiRecord, nobodyThere } = require('../lib/edge-walk.js');
const deployCommand = require('../../src/commands/deploy.js');
const { selectTargets, buildForwardedFlags } = deployCommand;
const { parseArgv } = require('@omega.js/devkit/argv');
const { recordDeploy } = require('@omega.js/devkit/deploy-record');
// The walk refuses a brand whose frameworks are not on this manager's version
const { version: FAMILY_VERSION } = require('../../package.json');

// ─── Fixture staging (commands/test.test.js pattern) ─────────────────────────

/**
 * Fake framework bin: appends { name, phase, cwd, argv } to <brand>/calls.log
 * on the way in and on the way out, holds the process between the two, and
 * exits 1 when this run's sentinel exists (`FAIL-<name>`). The two phases are
 * what makes concurrency observable: the names in a `GROUP` sentinel
 * wait for one another's START before they END, so a sequential fan-out
 * leaves the first of them waiting alone to its deadline.
 *
 * `SKIP-<name>` is the other sentinel: the verb prints ONE line and exits 0,
 * which is what a framework verb does when it steps aside on purpose (the
 * backend's `cloud.shared` skip). A deploy that ends well is recorded, as each verb's is.
 */
function fakeBinSource(name) {
  return `#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const brandRoot = path.resolve(__dirname, '..', '..', '..');
const record = (phase) => fs.appendFileSync(path.join(brandRoot, 'calls.log'), JSON.stringify({
  name: ${JSON.stringify(name)},
  phase: phase,
  cwd: process.cwd(),
  argv: process.argv.slice(2),
  ...('DEPLOY_FOLD_PROBE' in process.env ? { probe: process.env.DEPLOY_FOLD_PROBE } : {}),
}) + '\\n');
record('start');
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const groupFile = path.join(brandRoot, 'GROUP');
const group = fs.existsSync(groupFile) ? fs.readFileSync(groupFile, 'utf8').trim().split(',') : [];
const started = () => fs.readFileSync(path.join(brandRoot, 'calls.log'), 'utf8').split('\\n')
  .filter(Boolean).map((row) => JSON.parse(row)).filter((row) => row.phase === 'start').map((row) => row.name);
// A group member ends only once every member has started (or the deadline
// passes): no machine speed can make a sequential fan-out pass this.
const deadline = Date.now() + 8000;
if (group.includes(${JSON.stringify(name)})) {
  while (Date.now() < deadline && !group.every((member) => started().includes(member))) pause(50);
  if (!group.every((member) => started().includes(member))) console.error(${JSON.stringify(name)} + ': gave up waiting for the group to start');
} else {
  pause(120);
}
record('end');
if (fs.existsSync(path.join(brandRoot, 'SKIP-' + ${JSON.stringify(name)}))) {
  console.log('  Skipping the ' + ${JSON.stringify(name)} + ' deploy: cloud.shared is true');
  process.exit(0);
}
if (fs.existsSync(path.join(brandRoot, 'FAIL-' + ${JSON.stringify(name)}))) process.exit(1);
if (!process.argv.includes('--dry-run')) require(${JSON.stringify(require.resolve('@omega.js/devkit/deploy-record'))}).recordDeploy({ dir: process.cwd(), target: ${JSON.stringify(name)} });
`;
}

/**
 * Fake framework scaffold: the `ensureTarget` the fan-out calls IN-PROCESS
 * through `@omega.js/<framework>/ensure-target`. It records the same
 * `{ name, phase, cwd, argv }` row the bins write, so the ordering assertions
 * read a scaffold exactly as they always did, and throws when this run's
 * `FAIL-scaffold-<name>` sentinel exists, so a case can break a target's
 * scaffold without breaking its deploy.
 */
function fakeEnsureTargetSource(name) {
  return `const fs = require('fs');
const path = require('path');
const brandRoot = path.resolve(__dirname, '..', '..', '..');

exports.ensureTarget = async ({ projectDir }) => {
  fs.appendFileSync(path.join(brandRoot, 'calls.log'), JSON.stringify({
    name: ${JSON.stringify(name)},
    phase: 'scaffold',
    cwd: projectDir,
    argv: ['scaffold'],
  }) + '\\n');

  if (fs.existsSync(path.join(brandRoot, 'FAIL-scaffold-' + ${JSON.stringify(name)}))) {
    throw new Error('scaffold refused');
  }

  return { written: [], merged: [], changed: [] };
};
`;
}

/**
 * The fake website framework's `@omega.js/web/deploy`: the REAL look for files with one address,
 * which only reads the target, loaded when the run asks for it.
 */
const WEB_DEPLOY_SOURCE = `exports.refuseSharedAddresses = (...asked) => require(${JSON.stringify(require.resolve('@omega.js/web/deploy'))}).refuseSharedAddresses(...asked);\n`;

/**
 * Stage a brand monorepo with a web target and a backend target (LISTED so the
 * web dir sorts before backend: the order comes from TARGET_ORDER), plus fake
 * framework packages. The config names a repo owner, since a snapshot-lane run
 * derives its push address from it.
 *
 * @param {string[]} [extra] - Further target types to stage ('desktop', …), the
 *   surfaces that deploy TOGETHER after the backend.
 * @param {object} [options]
 * @param {boolean} [options.live] - Whether this computer has deployed the backend before (default true)
 * @returns {{ scratch: string, brand: string }} the staged tree
 */
function stageBrand(extra = [], { live = true } = {}) {
  const scratch = mkTmp('mgr-deploy-cmd-');
  const brand = path.join(scratch, 'brand');
  const types = ['web', 'backend', ...extra];

  jetpack.write(path.join(brand, 'package.json'), JSON.stringify({
    name: 'fixture-brand', private: true, workspaces: ['targets/*'],
  }));
  jetpack.write(path.join(brand, 'config', 'omega.json5'), `{
  brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://fixture-brand.test' },
  repo: { provider: 'github', owner: 'Fixture-Org' },
  targets: { ${types.map((type) => `${type}: { type: '${type}' }`).join(', ')} },
}
`);

  for (const type of types) {
    jetpack.write(path.join(brand, 'targets', type, 'package.json'), JSON.stringify({
      name: type, private: true, dependencies: { [`@omega.js/${type}`]: '*' }, scripts: { deploy: 'omega deploy' },
    }));

    const pkgDir = path.join(brand, 'node_modules', `@omega.js/${type}`);
    jetpack.write(path.join(pkgDir, 'package.json'), JSON.stringify({
      name: `@omega.js/${type}`, version: FAMILY_VERSION, bin: { omega: './bin.js' },
    }));
    jetpack.write(path.join(pkgDir, 'bin.js'), fakeBinSource(type));
    jetpack.write(path.join(pkgDir, 'ensure-target.js'), fakeEnsureTargetSource(type));
    if (type === 'web') jetpack.write(path.join(pkgDir, 'deploy.js'), WEB_DEPLOY_SOURCE);

    // The target's own `omega` on its npm-script PATH: `npm run deploy` reaches the fake bin
    const binDir = path.join(brand, 'targets', type, 'node_modules', '.bin');
    fs.chmodSync(path.join(pkgDir, 'bin.js'), 0o755);
    fs.mkdirSync(binDir, { recursive: true });
    fs.symlinkSync(path.join(pkgDir, 'bin.js'), path.join(binDir, 'omega'));
  }
  if (live) recordDeploy({ dir: brand, target: 'backend' });

  return { scratch, brand };
}

/**
 * The spawns of ONE verb from the brand's call log, in the order they STARTED
 * (`deploy` by default, which is what most cases are about). The root's own
 * steps record themselves there too: the delivery lane, which must run before
 * the first spawn, and the snapshot push, which must run after every
 * scaffold. `{ all: true }` is how the ordering assertions see the whole
 * run, and `{ phases: true }` keeps each bin's end marker for the concurrency
 * assertion.
 */
function readCalls(brand, { all = false, phases = false, verb = 'deploy' } = {}) {
  const logPath = path.join(brand, 'calls.log');
  if (!fs.existsSync(logPath)) return [];
  const entries = fs.readFileSync(logPath, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
  const started = phases ? entries : entries.filter((entry) => entry.phase !== 'end');
  return all ? started : started.filter((entry) => entry.argv[0] === verb);
}

/** `<target>:<verb>` per row of the whole run, the root's own steps by name. */
function readSequence(brand) {
  return readCalls(brand, { all: true }).map((entry) => (entry.argv.length > 0 ? `${entry.name}:${entry.argv[0]}` : entry.name));
}

/** Run the command from `cwd` with parsed options, restoring cwd; answers the exit code the command returns. */
async function runDeployCommand(cwd, options = {}) {
  manageCalls.length = 0;
  pushes.length = 0;
  refWaits.length = 0;
  composes.length = 0;
  stops.length = 0;
  const cwd0 = process.cwd();
  const restoreTee = require('@omega.js/devkit/attach-log-file').mark();
  process.chdir(cwd);
  try {
    return await deployCommand({ _: ['deploy'], env: deployEnv(), ...options });
  } finally {
    // The verb tees to <brandRoot>/logs/<verb>.log — release the writers
    // so the next case starts from an unpatched stdout.
    restoreTee();
    process.chdir(cwd0);
  }
}

/** Run the command as runDeployCommand does, keeping every line the case <t> printed, warnings and errors included, colors stripped. */
async function runCapturingLog(t, cwd, options = {}) {
  const captured = captureConsole(t, ['log', 'warn', 'error']);
  const code = await runDeployCommand(cwd, options);
  const lines = captured.map(stripVTControlCharacters);
  // The summary is what follows its heading: earlier `⊘ <name>:` lines are the run's own notes.
  const heading = lines.findLastIndex((line) => line.trim() === 'Deploy summary');
  const summary = heading === -1 ? '' : lines.slice(heading + 1).join('\n');
  return { code, lines, printed: lines.join('\n'), summary };
}

/** Give one target's entry in a staged brand's config a key nobody declares. */
function badEntry(brand, name) {
  const configPath = path.join(brand, 'config', 'omega.json5');
  fs.writeFileSync(configPath, fs.readFileSync(configPath, 'utf8').replace(`${name}: { type: '${name}' }`, `${name}: { type: '${name}', notAKey: true }`));
}

/** Add a custom target to a staged brand: its config entry and a package.json carrying `scripts`. */
function addCustomTarget(brand, name, scripts = {}) {
  const configPath = path.join(brand, 'config', 'omega.json5');
  fs.writeFileSync(configPath, fs.readFileSync(configPath, 'utf8').replace('targets: {', `targets: { ${name}: { type: 'custom' },`));
  jetpack.write(path.join(brand, 'targets', name, 'package.json'), JSON.stringify({ name, private: true, scripts }));
}

// ─── A website deploy that writes at GitHub ──────────────────────────────────

/** The fake website framework's `omega` with the real check of a deploy: devkit's own, the real sender its one step. */
const CHECKING_BIN = `#!/usr/bin/env node
const { runDeployPrecheck } = require(${JSON.stringify(require.resolve('@omega.js/devkit/deploy-precheck'))});
const { publishTargetSecrets } = require(${JSON.stringify(require.resolve('@omega.js/devkit/target-secrets'))});
const logger = { log: console.log, warn: console.log, error: console.log };
runDeployPrecheck({
  projectDir: process.cwd(), framework: '@omega.js/web', options: {}, logger,
  steps: [{ name: 'push-secrets', fatal: true, run: ({ projectDir, env }) => publishTargetSecrets({ targetDir: projectDir, target: 'web', logger, env }) }],
});
`;

// What `gh secret list` and `gh secret delete` do at a repo that keeps its secrets in the file beside it
const KEEPING_GH = `#!/usr/bin/env node
const fs = require('node:fs');
const file = require('node:path').join(__dirname, 'held.json');
const held = JSON.parse(fs.readFileSync(file, 'utf8'));
const [, verb, name] = process.argv.slice(2);
if (verb === 'delete') fs.writeFileSync(file, JSON.stringify(held.filter((one) => one !== name)));
else process.stdout.write(JSON.stringify(held.map((one) => ({ name: one }))));
`;

/**
 * GitHub for more than one deploy: its repo holds these secrets, and one that is deleted is gone from the next list.
 * @param {string[]} names
 * @returns {{ gh: object, held: function(): string[] }} `gh` as `deployEnv` takes it, and the names it holds now
 */
function keepingGh(names) {
  const root = writeTree({ 'gh.js': KEEPING_GH, 'held.json': JSON.stringify(names) }, 'mgr-deploy-gh-');
  const program = path.join(root, 'gh.js');
  fs.chmodSync(program, 0o755);

  return {
    // `set` reads the value it is sent, or a sender still writing would fail
    gh: { 'secret list': { runs: program }, 'secret delete': { runs: program }, 'secret set': { stdin: true } },
    held: () => JSON.parse(fs.readFileSync(path.join(root, 'held.json'), 'utf8')),
  };
}

// A stepped-aside summary row: its name, a colon, then a reason.
const skippedRow = (name) => new RegExp(`^\\s*⊘ ${name}: \\S`, 'm');
const NOT_ATTEMPTED = /not attempted after the failure/;

describe('deploy-command', () => {
  // ─── Execution over the staged brand ─────────────────────────────────────────
  test('a custom target\'s own deploy script runs bare: no --snapshot, no brand flag', async () => {
    const { brand } = stageBrand();
    const configPath = path.join(brand, 'config', 'omega.json5');
    fs.writeFileSync(configPath, fs.readFileSync(configPath, 'utf8').replace("targets: {", "targets: { api: { type: 'custom' },"));
    const record = "node -e \"require('fs').appendFileSync(require('path').join(process.cwd(),'..','..','calls.log'), JSON.stringify({name:'api',phase:'start',cwd:process.cwd(),argv:['deploy'].concat(process.argv.slice(1))})+'\\n')\"";
    jetpack.write(path.join(brand, 'targets', 'api', 'package.json'), JSON.stringify({ name: 'api', private: true, scripts: { deploy: record } }));

    const code = await runDeployCommand(brand, { direct: false, platforms: 'mac' });

    const api = readCalls(brand).find((call) => call.name === 'api');
    assert.ok(api, 'the custom target deployed');
    assert.deepStrictEqual(api.argv, ['deploy'], 'the brand\'s own script hears neither the root\'s --snapshot nor a brand flag');
    const web = readCalls(brand).find((call) => call.name === 'web');
    assert.ok(web.argv.includes('--snapshot=sha1234567890abcdef'), 'while the framework\'s own `omega deploy` still hears them');
    assert.strictEqual(code, undefined);
  });

  test("a target's deploy starts from the shell: the delivery lane's brand .env load never rides into it", async (t) => {
    const { brand } = stageBrand();
    jetpack.write(path.join(brand, '.env'), 'DEPLOY_FOLD_PROBE="brand-made-up"\n');
    const env = deployEnv({ OMEGA_HOME: mkTmp('mgr-deploy-home-'), DEPLOY_FOLD_PROBE: undefined });
    manageSideEffect = realManageLoad;
    t.after(() => { manageSideEffect = () => {}; });

    const code = await runDeployCommand(brand, { env });

    assert.strictEqual(code, undefined, 'all targets green');
    assert.strictEqual(env.DEPLOY_FOLD_PROBE, 'brand-made-up', "the lane's load landed in its own env");
    assert.deepStrictEqual(readCalls(brand).map((call) => [call.name, call.probe]), [['backend', undefined], ['web', undefined]], 'no target starts with a brand .env value as a shell key: it folds its own cascade');
  });

  test("a custom target's deploy starts with the brand's keys, read for production: nothing in it can fold them", async (t) => {
    const { brand } = stageBrand();
    const record = `node -e "require('fs').appendFileSync(require('path').join(process.cwd(),'..','..','calls.log'), JSON.stringify({name:'api',phase:'start',argv:['deploy'],probe:process.env.DEPLOY_FOLD_PROBE})+'\\n')"`;
    addCustomTarget(brand, 'api', { deploy: record });
    jetpack.write(path.join(brand, '.env'), 'DEPLOY_FOLD_PROBE="base-made-up"\n');
    jetpack.write(path.join(brand, '.env.development'), 'DEPLOY_FOLD_PROBE="development-made-up"\n');
    jetpack.write(path.join(brand, '.env.production'), 'DEPLOY_FOLD_PROBE="production-made-up"\n');
    manageSideEffect = realManageLoad;
    t.after(() => { manageSideEffect = () => {}; });

    const code = await runDeployCommand(brand, { env: deployEnv({ OMEGA_HOME: mkTmp('mgr-deploy-home-'), DEPLOY_FOLD_PROBE: undefined }) });

    assert.strictEqual(code, undefined, 'all targets green');
    const probes = Object.fromEntries(readCalls(brand).map((call) => [call.name, call.probe]));
    assert.deepStrictEqual(probes, { backend: undefined, web: undefined, api: 'production-made-up' });
  });

  test('bare run fans out to every target, BACKEND FIRST, each spawned `deploy` in its own cwd', async () => {
    const { brand } = stageBrand();
    const code = await runDeployCommand(brand);

    const calls = readCalls(brand);
    assert.strictEqual(calls.length, 2);
    // Order is TARGET_ORDER (backend → web), not the directory listing
    assert.deepStrictEqual(calls.map((c) => c.name), ['backend', 'web']);
    for (const call of calls) {
      // The only flag a bare run carries is the root's own word about the
      // delivery it performed for the whole run, never a user flag.
      assert.deepStrictEqual(call.argv, ['deploy', '--snapshot=sha1234567890abcdef'], 'bare per-target: the deploy command and the root delivery hand-off');
    }
    assert.strictEqual(calls[0].cwd, path.join(brand, 'targets', 'backend'));
    assert.strictEqual(calls[1].cwd, path.join(brand, 'targets', 'web'));
    assert.strictEqual(code, undefined, 'all targets green → no error exit code');
  });

  test('flags forward verbatim to every target; --target= is consumed here', async () => {
    const { brand } = stageBrand();
    // The parse shape: kebab original + camelCase twin (the twin must NOT forward twice)
    await runDeployCommand(brand, { 'dry-run': true, dryRun: true, direct: true });

    const calls = readCalls(brand);
    assert.strictEqual(calls.length, 2);
    for (const call of calls) {
      assert.deepStrictEqual(call.argv, ['deploy', '--dry-run', '--direct']);
    }
  });

  test('--target= picks by target NAME; nothing else runs', async () => {
    const { brand } = stageBrand();
    await runDeployCommand(brand, { target: 'web' });

    let calls = readCalls(brand);
    assert.deepStrictEqual(calls.map((c) => c.name), ['web']);
    assert.deepStrictEqual(calls[0].argv, ['deploy', '--snapshot=sha1234567890abcdef'], '--target= never forwards');

    fs.rmSync(path.join(brand, 'calls.log'));
    await runDeployCommand(brand, { target: 'backend,web' });
    calls = readCalls(brand);
    assert.deepStrictEqual(calls.map((c) => c.name), ['backend', 'web'], 'order stays backend-first regardless of the flag order');
  });

  // `--only` is firebase's own flag on the backend target, so accepting it at the
  // brand root would mean two things at once
  test('--only and --except are REFUSED, not ignored and not aliased — zero spawns', async () => {
    const { brand } = stageBrand();

    await assert.rejects((() => runDeployCommand(brand, { only: 'web' }))(), (error) => {
        assert.strictEqual(error.refusal, true, 'a refusal prints its message alone (no stack)');
        assert.match(error.message, /--only is retired: pick targets with --target=/);
        assert.match(error.message, /firebase's own --only hosting runs from targets\/backend/, 'the sentence names where the firebase flag DOES belong');
        return true;
      });
    await assert.rejects((() => runDeployCommand(brand, { except: 'backend' }))(), { message: /--except is retired/ });

    assert.deepStrictEqual(readCalls(brand, { all: true }), [], 'not even the delivery lane ran');
  });

  test('a --target= token matching nothing STOPS the run — never a matched subset, never deploy-everything', async () => {
    const { brand } = stageBrand();

    await assert.rejects((() => runDeployCommand(brand, { target: 'hosting' }))(), (error) => {
        assert.strictEqual(error.refusal, true);
        assert.match(error.message, /Unknown --target token "hosting"/);
        assert.match(error.message, /this brand's targets are backend, web/, 'the error names what the brand actually has');
        return true;
      });

    // A typo BESIDE a real target must not quietly deploy the matched half
    await assert.rejects((() => runDeployCommand(brand, { target: 'web,hosting' }))(), { message: /Unknown --target token "hosting"/ });

    assert.deepStrictEqual(readCalls(brand, { all: true }), [], 'not even the delivery lane ran');
  });

  test('a failing backend STOPS the run before web (later targets depend on it) — exit 1', async () => {
    const { brand } = stageBrand();
    fs.writeFileSync(path.join(brand, 'FAIL-backend'), '');
    const code = await runDeployCommand(brand);

    assert.deepStrictEqual(readCalls(brand).map((c) => c.name), ['backend'], 'web never deployed after the backend failure');
    assert.strictEqual(code, 1);
  });

  test('a backend that SKIPS (one line, exit 0) never stops the group, and reads green', async (t) => {
    const { brand } = stageBrand();
    // What the backend verb does on a shared cloud project: it prints its skip
    // line and exits 0. The gate ahead of the group stops the run on FAILURE
    // only, so the fan-out has nothing to add: the verb's own line rides through
    // its inherited stdout and the summary ticks the target.
    fs.writeFileSync(path.join(brand, 'SKIP-backend'), '');

    const { code, printed } = await runCapturingLog(t, brand);

    assert.deepStrictEqual(readCalls(brand).map((c) => c.name), ['backend', 'web'], 'web still deploys after the skipped backend');
    assert.strictEqual(code, undefined, 'a skip is not a failure: the run stays green');
    assert.ok(printed.includes('✓ backend'), `the summary ticks the skipped target (printed: ${printed})`);
  });

  test('--continue-on-error keeps going past the failure, still exit 1', async () => {
    const { brand } = stageBrand();
    fs.writeFileSync(path.join(brand, 'FAIL-backend'), '');
    const code = await runDeployCommand(brand, { 'continue-on-error': true, continueOnError: true });

    const calls = readCalls(brand);
    assert.deepStrictEqual(calls.map((c) => c.name), ['backend', 'web']);
    for (const call of calls) {
      assert.deepStrictEqual(call.argv, ['deploy', '--snapshot=sha1234567890abcdef'], 'the brand-level bail switch never forwards');
    }
    assert.strictEqual(code, 1);
  });

  // ─── The summary: stepped aside versus never attempted ───────────────────────
  test('a custom target with no deploy script is its own skipped row, and a passing run names no failure', async (t) => {
    const { brand } = stageBrand();
    addCustomTarget(brand, 'factory');

    const { code, printed, summary } = await runCapturingLog(t, brand);

    assert.ok(skippedRow('factory').test(summary), `the custom target reads as stepped aside, with its reason (printed: ${printed})`);
    assert.ok(printed.includes('✓ web'), `the web deploy passed (printed: ${printed})`);
    assert.strictEqual(NOT_ATTEMPTED.test(printed), false, `nothing failed, so nothing went unattempted (printed: ${printed})`);
    assert.strictEqual(code, undefined, 'the run exits 0');
  });

  test('a --dry-run plans a custom target\'s script: a skipped row, and no "not attempted" line', async (t) => {
    const { brand } = stageBrand();
    addCustomTarget(brand, 'api', { deploy: 'node -e "process.exit(0)"' });

    const { printed, summary } = await runCapturingLog(t, brand, { 'dry-run': true, dryRun: true });

    assert.ok(skippedRow('api').test(summary), `the planned custom target reads as stepped aside (printed: ${printed})`);
    assert.strictEqual(NOT_ATTEMPTED.test(printed), false, `a dry run stopped nothing (printed: ${printed})`);
  });

  test('a failing backend counts the group it stopped as not attempted, and exits 1', async (t) => {
    const { brand } = stageBrand(['desktop']);
    fs.writeFileSync(path.join(brand, 'FAIL-backend'), '');

    const { code, printed } = await runCapturingLog(t, brand);

    assert.ok(/⊘ 2 targets? not attempted after the failure/.test(printed), `web and desktop never ran (printed: ${printed})`);
    assert.strictEqual(code, 1);
  });

  test('--continue-on-error past a failing backend: failed, passed and skipped rows, and no "not attempted" line', async (t) => {
    const { brand } = stageBrand();
    addCustomTarget(brand, 'factory');
    fs.writeFileSync(path.join(brand, 'FAIL-backend'), '');

    const { code, printed, summary } = await runCapturingLog(t, brand, { 'continue-on-error': true, continueOnError: true });

    assert.ok(/^\s*✗ backend/m.test(summary), `the backend reads as failed (printed: ${printed})`);
    assert.ok(/^\s*✓ web/m.test(summary), `the web target reads as passed (printed: ${printed})`);
    assert.ok(skippedRow('factory').test(summary), `the custom target reads as stepped aside (printed: ${printed})`);
    assert.strictEqual(NOT_ATTEMPTED.test(printed), false, `every target was attempted (printed: ${printed})`);
    assert.strictEqual(code, 1);
  });

  test('outside any brand: errors with exit 1', async () => {
    const scratch = mkTmp('mgr-deploy-cmd-nobrand-');
    const code = await runDeployCommand(scratch);
    assert.strictEqual(code, 1);
  });

  test('cli routes `deploy` through ALIASES to the command file', () => {
    const Main = require('../../src/cli.js');
    assert.ok(Object.prototype.hasOwnProperty.call(Main.config.aliases, 'deploy'));
    assert.ok(fs.existsSync(path.join(Main.config.commandsDir, 'deploy.js')));
  });

  // ─── The delivery lane ────────────────────────────────────────────────
  test('the delivery lane runs ONCE, before the first target — brand inputs land before anything publishes', async () => {
    const { brand } = stageBrand();
    await runDeployCommand(brand);

    assert.deepStrictEqual(readSequence(brand), ['delivery-lane', 'backend:scaffold', 'web:scaffold', 'lockfile-gate', 'behind-check', 'compose-workflows', 'snapshot-push', 'snapshot-wait-ref', 'backend:deploy', 'web:deploy']);
    assert.strictEqual(manageCalls.length, 1, 'one lane pass for the whole fan-out, not one per target');
    assert.strictEqual(manageCalls[0].startDir, brand);
  });

  test('the lane deploy runs IS the boot lane — one constant, two triggers', async () => {
    const { brand } = stageBrand();
    await runDeployCommand(brand);

    // The lane is asked for BY NAME, so its service list can never be a second
    // copy of BOOT_SERVICES: manage resolves 'boot' to that constant
    // (commands/manage/walk.test.js pins the resolution), and deploy hand-picks nothing.
    assert.strictEqual(manageCalls[0].options.lane, 'boot');
    assert.strictEqual(manageCalls[0].options.service, undefined);
  });

  // ─── The accounts after a brand's first backend deploy ────────────────
  test('the first deploy of a backend from this computer ends with one run of the account service, after every target', async () => {
    const { brand } = stageBrand(['desktop'], { live: false });

    const code = await runDeployCommand(brand);

    assert.strictEqual(code, undefined);
    assert.deepStrictEqual(manageCalls.map(({ options }) => options.service), [undefined, 'account']);
    assert.strictEqual(manageCalls[1].startDir, brand);
    const rows = readCalls(brand, { all: true, phases: true });
    assert.deepStrictEqual(rows.slice(0, -1).filter(({ phase }) => phase === 'end').map(({ name }) => name).sort(), ['backend', 'desktop', 'web']);
    assert.strictEqual(rows.at(-1).name, 'account');
  });

  for (const [what, { live = false, sentinel, options = {}, code }] of Object.entries({
    'one after it': { live: true },
    'one whose backend fails': { sentinel: 'FAIL-backend', options: { 'continue-on-error': true, continueOnError: true }, code: 1 },
    'one whose backend steps aside': { sentinel: 'SKIP-backend' },
    'a dry run': { options: { 'dry-run': true, dryRun: true } },
    'one of the website alone': { options: { target: 'web' } },
  })) {
    test(`a deploy that is no first one of a backend runs no account service: ${what}`, async () => {
      const { brand } = stageBrand([], { live });
      if (sentinel) fs.writeFileSync(path.join(brand, sentinel), '');

      assert.strictEqual(await runDeployCommand(brand, options), code);

      assert.deepStrictEqual(manageCalls.map(({ options: { service } }) => service), [undefined]);
    });
  }

  test('a first deploy whose backend fails is none: the next one that ends well runs the account service', async () => {
    const { brand } = stageBrand([], { live: false });
    fs.writeFileSync(path.join(brand, 'FAIL-backend'), '');
    assert.strictEqual(await runDeployCommand(brand), 1);
    fs.rmSync(path.join(brand, 'FAIL-backend'));

    assert.strictEqual(await runDeployCommand(brand), undefined);

    assert.deepStrictEqual(manageCalls.map(({ options }) => options.service), [undefined, 'account']);
  });

  test('an account service that cannot finish fails the first deploy, which names the command that does', async (t) => {
    const { brand } = stageBrand([], { live: false });
    manageReport = ({ service }) => ({ hasErrors: service === 'account', results: {}, brand: {} });
    t.after(() => { manageReport = { hasErrors: false, results: {}, brand: {} }; });

    const { code, printed } = await runCapturingLog(t, brand);

    assert.strictEqual(code, 1);
    assert.ok(printed.includes('npx omega manage --service=account'), printed);
    assert.ok(printed.includes('✓ backend'), 'the deploy itself still reads as it was');
  });

  test('--dry-run reaches the lane too — a planned deploy plans its delivery', async () => {
    const { brand } = stageBrand();
    await runDeployCommand(brand, { 'dry-run': true, dryRun: true });

    assert.strictEqual(manageCalls[0].options.dryRun, true);
  });

  test('a delivery lane with errors stops the deploy — nothing publishes on broken inputs', async () => {
    const { brand } = stageBrand();
    manageReport = { hasErrors: true, results: {}, brand: {} };

    try {
      const code = await runDeployCommand(brand);

      assert.strictEqual(code, 1);
      assert.deepStrictEqual(readCalls(brand), [], 'no target was spawned');
    } finally {
      manageReport = { hasErrors: false, results: {}, brand: {} };
    }
  });

  // ─── The one push, and the parallel group ─────────────────────────────
  test('the ONE lane pushes ONCE at the root, and every target dispatches against that sha', async () => {
    const { brand } = stageBrand();
    const code = await runDeployCommand(brand);

    assert.strictEqual(pushes.length, 1, 'one push for the whole fan-out, never one per target');
    assert.strictEqual(pushes[0].brandRoot, brand, 'the BRAND folder is what rides');
    assert.strictEqual(pushes[0].ref, 'omega-deploy', 'the one branch CI ever builds');
    assert.deepStrictEqual({ owner: pushes[0].owner, repo: pushes[0].repo }, { owner: 'Fixture-Org', repo: 'fixture-brand-omega' }, 'the push address is the brand repo the config names');

    // And the ref has to CARRY that push before a target dispatches against it:
    // GitHub resolves the branch on its side, so a dispatch sent in the
    // same second can start a run on the snapshot before this one.
    assert.strictEqual(refWaits.length, 1, 'the root waits for the ref once, for the whole run');
    assert.deepStrictEqual({ ref: refWaits[0].ref, sha: refWaits[0].sha }, { ref: 'omega-deploy', sha: 'sha1234567890abcdef' }, 'it waits for the very sha the root just pushed');

    const sequence = readSequence(brand);
    assert.ok(sequence.indexOf('snapshot-push') < sequence.indexOf('snapshot-wait-ref')
      && sequence.indexOf('snapshot-wait-ref') < sequence.indexOf('backend:deploy'), `the wait sits between the push and the first dispatch (got ${JSON.stringify(sequence)})`);

    const calls = readCalls(brand);
    assert.deepStrictEqual(calls.map((call) => call.name), ['backend', 'web']);
    for (const call of calls) {
      assert.deepStrictEqual(call.argv, ['deploy', '--snapshot=sha1234567890abcdef'], 'every target is told the sha the root pushed');
    }
    assert.strictEqual(code, undefined, 'all targets green → no error exit code');
  });

  // What a stop does to the delivery's steps is devkit's, with its own cases
  test('the run hears a stop from before its delivery on, and hands it to the delivery', async () => {
    const { brand } = stageBrand();

    await runDeployCommand(brand);

    assert.strictEqual(stops.length, 1);
    assert.strictEqual(stops[0]?.ask(), null, 'a stop nobody asked yet');
  });

  test('the snapshot address composes the PRODUCTION config, never the machine\'s', async () => {
    const { brand } = stageBrand();
    // A brand whose production layer names a different repo: the snapshot is a
    // production artifact, and an address read off this machine's ambient
    // environment (a terminal answers `development`) would push it to a repo the
    // targets never dispatch against.
    jetpack.write(path.join(brand, 'config', 'omega.production.json5'), `{
  repo: { provider: 'github', owner: 'Prod-Org' },
}
`);

    // The machine stating what a developer's terminal states.
    await runDeployCommand(brand, { env: deployEnv({ OMEGA_ENVIRONMENT: 'development' }) });

    assert.strictEqual(pushes[0].owner, 'Prod-Org', 'the push goes to the production org');
    assert.strictEqual(composes[0].owner, 'Prod-Org', 'and the composed workflows to the same repo');
  });

  test('the root checks it is current and composes the workflows ONCE, before the group, and commits nothing', async () => {
    const { brand } = stageBrand(['desktop']);

    await runDeployCommand(brand);

    assert.strictEqual(composes.length, 1, 'one workflow compare for the whole fan-out, never one per target');
    assert.deepStrictEqual({ brandRoot: composes[0].brandRoot, branch: composes[0].branch, repo: composes[0].repo }, { brandRoot: brand, branch: 'main', repo: 'fixture-brand-omega' }, 'the composed files of THIS brand go to its repo\'s default branch');

    // Both run before a single target is spawned, and in this order: a refusal
    // has to land before anything is written anywhere.
    const sequence = readSequence(brand);
    const firstDeploy = sequence.findIndex((entry) => entry.endsWith(':deploy'));
    assert.ok(sequence.indexOf('lockfile-gate') !== -1
      && sequence.indexOf('lockfile-gate') < sequence.indexOf('behind-check')
      && sequence.indexOf('behind-check') < sequence.indexOf('compose-workflows')
      && sequence.indexOf('compose-workflows') < sequence.indexOf('snapshot-push')
      && sequence.indexOf('snapshot-push') < firstDeploy, `gate the lockfile, check, compose, push, then the targets (got ${JSON.stringify(sequence)})`);

    for (const call of readCalls(brand)) {
      assert.deepStrictEqual(call.argv, ['deploy', '--snapshot=sha1234567890abcdef'], 'the root delivered: no child repeats it');
      assert.ok(!call.argv.includes('--no-sync'), 'the flag is retired with the push lane');
    }
  });

  test('a --dry-run and a --direct run deliver NOTHING at the root', async () => {
    const { brand } = stageBrand();

    await runDeployCommand(brand, { 'dry-run': true, dryRun: true });
    assert.strictEqual(pushes.length, 0, 'a dry run promises to send nothing at all');
    assert.strictEqual(composes.length, 0, 'the default branch is not touched either');

    await runDeployCommand(brand, { direct: true });
    assert.strictEqual(pushes.length, 0, 'a --direct run publishes from this machine without dispatching');
    for (const call of readCalls(brand, { verb: 'deploy' })) {
      assert.ok(!call.argv.includes('--snapshot=sha1234567890abcdef'), 'and neither forwards a sha for a delivery nobody ran');
    }
  });

  test('a --dry-run pushes NOTHING: the run promises to send nothing at all', async () => {
    const { brand } = stageBrand();

    await runDeployCommand(brand, { 'dry-run': true, dryRun: true });

    assert.strictEqual(pushes.length, 0);
    for (const call of readCalls(brand)) {
      assert.deepStrictEqual(call.argv, ['deploy', '--dry-run'], 'and no sha is forwarded for a snapshot nobody pushed');
    }
  });

  test('web, desktop and extension deploy CONCURRENTLY, after the backend', async () => {
    const { brand } = stageBrand(['desktop', 'extension']);
    fs.writeFileSync(path.join(brand, 'GROUP'), 'web,desktop,extension');
    const code = await runDeployCommand(brand);

    const calls = readCalls(brand, { phases: true }).filter((entry) => entry.name !== 'delivery-lane');
    const starts = calls.filter((entry) => entry.phase === 'start').map((entry) => entry.name);
    const ends = calls.filter((entry) => entry.phase === 'end').map((entry) => entry.name);

    assert.strictEqual(starts[0], 'backend', 'the API goes live before the surfaces that call it');
    assert.deepStrictEqual(starts.slice(1).sort(), ['desktop', 'extension', 'web'], 'and the three surfaces all ran');
    assert.strictEqual(ends[0], 'backend', 'the backend is finished before the group is spawned');

    // The group's three all START before the first of them ENDS: a sequential
    // fan-out could not produce this order.
    const groupStarts = calls.filter((entry) => entry.phase === 'start' && entry.name !== 'backend');
    const firstGroupEnd = calls.findIndex((entry) => entry.phase === 'end' && entry.name !== 'backend');
    assert.strictEqual(groupStarts.length, 3);
    for (const start of groupStarts) {
      assert.ok(calls.indexOf(start) < firstGroupEnd, `${start.name} started before any of the group had finished`);
    }

    assert.strictEqual(code, undefined);
  });

  test('a failing member of the group lets its siblings finish, then exits 1 naming it', async () => {
    const { brand } = stageBrand(['desktop', 'extension']);
    // The FIRST of the group: a run that stopped at a failure would leave
    // extension and desktop unpublished behind it.
    fs.writeFileSync(path.join(brand, 'FAIL-web'), '');

    const code = await runDeployCommand(brand);
    const ended = readCalls(brand, { phases: true }).filter((entry) => entry.phase === 'end').map((entry) => entry.name);

    assert.deepStrictEqual(ended.sort(), ['backend', 'desktop', 'extension', 'web'], 'every sibling ran to the end');
    assert.strictEqual(code, 1);
  });

  test('--target=web,desktop: no backend, and the two run together', async () => {
    const { brand } = stageBrand(['desktop', 'extension']);
    fs.writeFileSync(path.join(brand, 'GROUP'), 'web,desktop');
    await runDeployCommand(brand, { target: 'web,desktop' });

    const calls = readCalls(brand, { phases: true }).filter((entry) => entry.name !== 'delivery-lane');
    assert.deepStrictEqual(calls.filter((entry) => entry.phase === 'start').map((entry) => entry.name).sort(), ['desktop', 'web'], 'the picked set, and nothing else: no backend, no extension');

    const firstEnd = calls.findIndex((entry) => entry.phase === 'end');
    assert.strictEqual(calls.slice(0, firstEnd).filter((entry) => entry.phase === 'start').length, 2, 'both started before either finished');
  });

  // ─── The scaffold, before the push ────────────────────────────────────
  test('every selected target is SCAFFOLDED first, in order, before the push and before any deploy', async () => {
    const { brand } = stageBrand(['desktop']);
    const code = await runDeployCommand(brand);

    // A target's scaffold composes its workflow into the brand root, and the
    // snapshot is what carries it to the runner: scaffolding after the push
    // would dispatch a workflow the mirror does not hold yet.
    assert.deepStrictEqual(readSequence(brand).slice(0, 6), [
      'delivery-lane',
      'backend:scaffold',
      'web:scaffold',
      'desktop:scaffold',
      'lockfile-gate',
      'behind-check',
    ], 'every scaffold ran, in TARGET_ORDER, before the run\'s one delivery');

    for (const call of readCalls(brand, { verb: 'scaffold' })) {
      assert.deepStrictEqual(call.argv, ['scaffold'], 'the bare verb: no flags are forwarded to a scaffold');
      assert.strictEqual(call.cwd, path.join(brand, 'targets', call.name), 'each one runs in its own target dir');
    }

    assert.strictEqual(code, undefined);
  });

  test('a --dry-run scaffolds too, and still pushes nothing', async () => {
    const { brand } = stageBrand();
    await runDeployCommand(brand, { 'dry-run': true, dryRun: true });

    assert.deepStrictEqual(readCalls(brand, { verb: 'scaffold' }).map((call) => call.name), ['backend', 'web'], 'a dry run of a deploy scaffolds, exactly as every verb does');
    assert.strictEqual(pushes.length, 0);
  });

  test('a scaffold failure stops the run BEFORE the push: nothing pushed, nothing deployed', async () => {
    const { brand } = stageBrand();
    fs.writeFileSync(path.join(brand, 'FAIL-scaffold-backend'), '');

    const code = await runDeployCommand(brand);

    assert.deepStrictEqual(readCalls(brand, { verb: 'scaffold' }).map((call) => call.name), ['backend'], 'the run stops at the first failing scaffold');
    assert.strictEqual(pushes.length, 0, 'nothing was pushed');
    assert.deepStrictEqual(readCalls(brand), [], 'and no target deployed');
    assert.strictEqual(code, 1);
  });

  test('--target=web scaffolds web ONLY: the picked set is the scaffolded set', async () => {
    const { brand } = stageBrand(['desktop']);
    await runDeployCommand(brand, { target: 'web' });

    assert.deepStrictEqual(readCalls(brand, { verb: 'scaffold' }).map((call) => call.name), ['web']);
    assert.deepStrictEqual(readCalls(brand).map((call) => call.name), ['web']);
  });

  // ─── A target whose config is refused ─────────────────────────────────
  // The backend deploys first and alone, so a target left to refuse by itself would do it with the backend already live
  const BAD_LINES = {
    'its entry in the brand\'s config': (brand) => badEntry(brand, 'desktop'),
    'the brand\'s production overlay alone': (brand) => jetpack.write(path.join(brand, 'config', 'omega.production.json5'), '{ targets: { desktop: { notAKey: true } } }\n'),
    'the target\'s own config file': (brand) => jetpack.write(path.join(brand, 'targets', 'desktop', 'config', 'omega.json5'), '{ notAKey: true }\n'),
  };
  for (const [place, write] of Object.entries(BAD_LINES)) {
    test(`a bad line in ${place} stops the whole run first: nothing written, pushed or deployed, no backend live`, async (t) => {
      const { brand } = stageBrand(['desktop']);
      write(brand);

      const { code, printed } = await runCapturingLog(t, brand);

      assert.strictEqual(code, 1);
      assert.match(printed, /✗ desktop: config\/omega\.json5 is invalid:\s+1\. config\.notAKey is not a key the schema declares/);
      assert.match(printed, /Nothing was pushed and nothing deployed\./);
      assert.deepStrictEqual(readSequence(brand), [], 'not even the delivery lane ran');
    });
  }

  test('a target\'s own config file that does not load stops the run the same way, by the target\'s name', async (t) => {
    const { brand } = stageBrand(['desktop']);
    jetpack.write(path.join(brand, 'targets', 'desktop', 'config', 'omega.json5'), '{ broken\n');

    const { code, printed } = await runCapturingLog(t, brand);

    assert.strictEqual(code, 1);
    assert.match(printed, /✗ desktop: Failed to parse /);
    assert.deepStrictEqual(readSequence(brand), []);
  });

  // Its own deploy would stop on them, with the backend already live
  for (const [named, options] of [['a deploy', {}], ['a --dry-run', { 'dry-run': true, dryRun: true }]]) {
    test(`two posts of one address stop ${named} the same way, by the website's name and both files: no backend is deployed`, async (t) => {
      const { brand } = stageBrand();
      const posts = ['_posts/2026/guest/2026-01-10-one-title.md', '_posts/2026/tech/2026-01-12-one-title.md'];
      for (const file of posts) jetpack.write(path.join(brand, 'targets', 'web', 'src', file), '---\npost:\n  title: "One title"\n---\n\nIts words.\n');

      const { code, lines, printed } = await runCapturingLog(t, brand, options);

      assert.strictEqual(code, 1, printed);
      assert.strictEqual(lines.filter((line) => /✗ web: .*Permalink collision at \/blog\/one-title/.test(line) && posts.every((file) => line.includes(file))).length, 1, printed);
      assert.match(printed, /Nothing was pushed and nothing deployed\./);
      assert.deepStrictEqual(readSequence(brand), []);
    });
  }

  test('--target=web deploys the website of a brand whose desktop target has a bad line', async () => {
    const { brand } = stageBrand(['desktop']);
    badEntry(brand, 'desktop');

    const code = await runDeployCommand(brand, { target: 'web' });

    assert.strictEqual(code, undefined);
    assert.deepStrictEqual(readCalls(brand).map((call) => call.name), ['web']);
  });

  test('a bad line under the backend of a shared cloud project stops nobody: that backend steps aside, and the others deploy', async () => {
    const { brand } = stageBrand(['desktop']);
    badEntry(brand, 'backend');
    const configPath = path.join(brand, 'config', 'omega.json5');
    fs.writeFileSync(configPath, fs.readFileSync(configPath, 'utf8').replace('targets: {', 'cloud: { shared: true },\n  targets: {'));
    // What the backend verb does there: one line, exit 0
    fs.writeFileSync(path.join(brand, 'SKIP-backend'), '');

    const code = await runDeployCommand(brand);

    assert.strictEqual(code, undefined);
    assert.deepStrictEqual(readCalls(brand).map((call) => call.name).sort(), ['backend', 'desktop', 'web']);
  });

  // ─── A deploy that would close the API ───────────────────────────────────────
  const KEYS = ['made-up-new-key', 'made-up-old-key'];
  const CLOSES = `This deploy would close the API to everybody: Cloudflare does not send api.${DOMAIN} a key of OMEGA_EDGE_KEY. Run npx omega manage, then deploy again`;
  // Cloudflare's answers as the client's own fetch gets them, which has no seam
  const LOST = async () => { throw new TypeError('fetch failed', { cause: Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }) }); };

  /**
   * A staged brand that can have an edge key and holds two, as while one is changed, its zone at Cloudflare and its
   * live backend, which answers whoever asks.
   * @param {import('node:test').TestContext} t - The case both are answered for
   * @param {object} [world] - `keys`, the line of its `.env`; `proxied`, whether the API's DNS record is behind
   *   Cloudflare, `null` for no record; `sent`, the key the zone's rule sends, unset for no rule; `zone`, more of the
   *   zone's fields; `answers`, more of `fakeApi`'s; `cloudflare`, a fetch in place of them all; `token`, whether the
   *   `.env` has one; `live`, whether a backend is; and `gh`, what GitHub answers, as `deployEnv` takes it
   * @returns {{ brand: string, env: object, asked: function(): number }} The brand's root, the env to run with, and
   *   how often Cloudflare was asked
   */
  function stageKeyedBrand(t, { keys = KEYS.join(','), proxied = true, sent, zone, answers, cloudflare, token = true, live = true, gh } = {}) {
    const { brand } = stageBrand();
    const configPath = path.join(brand, 'config', 'omega.json5');
    fs.writeFileSync(configPath, fs.readFileSync(configPath, 'utf8').replace('targets: {', 'cloud: { provider: \'firebase\', config: { projectId: \'fixture-live\' } },\n  targets: {'));
    jetpack.write(path.join(brand, '.env'), `OMEGA_EDGE_KEY="${keys}"\n${token ? 'CLOUDFLARE_TOKEN="cfut_made-up"\n' : ''}`);

    const { responses } = requestRules(sent ? [{ ...ruleOf(`api.${DOMAIN}`, sent), id: 'ours-1' }] : null);
    const zones = [{ ...ZONE, ...zone }];
    const api = fakeApi({
      responses: {
        'GET /zones': zones, [`GET /zones?name=${DOMAIN}`]: zones, 'GET /zones/zone-1/dns_records': proxied === null ? [] : [apiRecord(DOMAIN, proxied)], ...responses, ...answers,
      },
    });
    const zoneFetch = t.mock.fn(cloudflare ?? cloudflareFetch(api));
    t.mock.method(globalThis, 'fetch', async (url, options) => {
      const { host } = new URL(url);
      if (host === 'api.cloudflare.com') return zoneFetch(url, options);
      if (host === `api.${DOMAIN}` && proxied === null) return nobodyThere(url);
      return live ? Response.json({ status: 'healthy', edgeKey: 'missing' }) : new Response('', { status: 404 });
    });

    return {
      brand,
      env: deployEnv({ OMEGA_HOME: mkTmp('mgr-deploy-home-'), CLOUDFLARE_TOKEN: undefined, OMEGA_EDGE_KEY: undefined }, gh),
      asked: () => zoneFetch.mock.callCount(),
    };
  }

  for (const [which, { options, says = [CLOSES], ...world }] of Object.entries({
    'whose API\'s DNS record is DNS alone': { proxied: false, sent: KEYS[0] },
    'whose zone has no rule for its API': {},
    'whose zone has no rule for its API, with nothing live yet': { live: false },
    'on a computer whose .env has the keys from before a change': { sent: 'a-key-of-another-computer' },
    'whose zone has no rule for its API, as a dry run': { options: { 'dry-run': true, dryRun: true } },
    'whose zone is paused at Cloudflare': { sent: KEYS[0], zone: { paused: true }, says: ['This deploy would close the API to everybody'] },
    'whose zone is still pending': { sent: KEYS[0], zone: { status: 'pending' }, says: ['This deploy would close the API to everybody', 'nameservers'] },
  })) {
    test(`the deploy of a brand with an edge key ${which} would close its API: it ends first, with nothing written, pushed or started`, async (t) => {
      const { brand, env } = stageKeyedBrand(t, world);

      const { code, lines, printed } = await runCapturingLog(t, brand, { env, ...options });

      assert.strictEqual(code, 1, printed);
      assert.strictEqual(lines.filter((line) => says.every((words) => line.includes(words))).length, 1, printed);
      assert.deepStrictEqual(readSequence(brand), []);
      assert.deepStrictEqual(KEYS.filter((key) => printed.includes(key)), [], 'no key is told');
    });
  }

  for (const [which, proxied] of [['no DNS record', null], ['a DNS record that is DNS alone', false]]) {
    test(`with nothing live and ${which}, a deploy closes no API: it goes on, and one line says that the API answers nobody until a manage`, async (t) => {
      const { brand, env } = stageKeyedBrand(t, { proxied, live: false });

      const { code, lines, printed } = await runCapturingLog(t, brand, { env });

      assert.strictEqual(code, undefined, printed);
      assert.strictEqual(lines.filter((line) => /answers nobody/.test(line) && line.includes('npx omega manage')).length, 1, printed);
      assert.deepStrictEqual(readCalls(brand).map((call) => call.name), ['backend', 'web']);
    });
  }

  // What GitHub lists of the repo's secrets, which its runner deploys with
  const HELD = { 'secret list': { stdout: JSON.stringify([{ name: 'OMEGA_ADMIN_KEY' }, { name: 'OMEGA_EDGE_KEY' }]) } };

  // No command of omega takes that key away while the backend asks for it, so by hand is the one way
  const BY_HAND = 'gh secret delete OMEGA_EDGE_KEY --repo Fixture-Org/fixture-brand-omega';

  test('a computer whose .env lacks the edge key that GitHub holds deploys nothing: one line names the manage that brings the key, and how a brand that is to have none drops it by hand', { skip: NO_RECORDED_TOOLS }, async (t) => {
    const { brand, env } = stageKeyedBrand(t, { keys: '', sent: KEYS[0], gh: HELD });

    const { code, lines, printed } = await runCapturingLog(t, brand, { env });

    assert.strictEqual(code, 1, printed);
    assert.strictEqual(lines.filter((line) => line.includes('npx omega manage') && line.includes(BY_HAND)).length, 1, printed);
    assert.deepStrictEqual(readSequence(brand), []);
  });

  // The website's real check deletes old keys at GitHub, and that list is all the backend's deploy can stop on
  test('a website deploy from that computer takes the other old key away and leaves the edge key, so the backend deploy after it still stops', { skip: NO_RECORDED_TOOLS }, async (t) => {
    const { gh, held } = keepingGh(['OLD_KEY', 'OMEGA_EDGE_KEY']);
    const { brand, env: own } = stageKeyedBrand(t, { keys: '', sent: KEYS[0], gh });
    const env = { ...own, ...NO_REGISTRY };
    for (const flag of CI_FLAGS) delete env[flag];
    // A folder with no git of its own keeps every key
    withOrigin(brand, 'https://github.com/Fixture-Org/fixture-brand-omega.git');
    fs.writeFileSync(path.join(brand, 'node_modules', '@omega.js/web', 'bin.js'), CHECKING_BIN);

    assert.strictEqual(await runDeployCommand(brand, { env, target: 'web' }), undefined);
    assert.deepStrictEqual(held(), ['OMEGA_EDGE_KEY']);

    const { code, lines, printed } = await runCapturingLog(t, brand, { env, target: 'backend' });

    assert.strictEqual(code, 1, printed);
    assert.strictEqual(lines.filter((line) => line.includes('OMEGA_EDGE_KEY') && line.includes('Fixture-Org/fixture-brand-omega')).length, 1, printed);
    assert.deepStrictEqual(readCalls(brand), [], 'no backend was deployed');
  });

  for (const [which, { gh = HELD, options, config = ['', ''] }] of Object.entries({
    'GitHub holds none either': { gh: { 'secret list': { stdout: JSON.stringify([{ name: 'OMEGA_ADMIN_KEY' }]) } } },
    'GitHub does not answer': { gh: { 'secret list': { status: 1, stderr: 'gh: Server Error (HTTP 502)\n' } } },
    'the deploy runs here, with --direct': { options: { direct: true } },
    'the brand names no repo, on a dry run': { options: { 'dry-run': true, dryRun: true }, config: [/^ {2}repo: .*\n/m, ''] },
    'the backend is a server of the brand\'s own, which turns nobody away': { config: ['backend: { type: \'backend\' }', 'backend: { type: \'backend\', projectType: \'custom\' }'] },
  })) {
    test(`with no edge key in .env the deploy goes on when ${which}`, { skip: NO_RECORDED_TOOLS }, async (t) => {
      const { brand, env } = stageKeyedBrand(t, { keys: '', sent: KEYS[0], gh });
      const configPath = path.join(brand, 'config', 'omega.json5');
      fs.writeFileSync(configPath, fs.readFileSync(configPath, 'utf8').replace(...config));

      const { code, printed } = await runCapturingLog(t, brand, { env, ...options });

      assert.strictEqual(code, undefined, printed);
      assert.deepStrictEqual(readCalls(brand).map((call) => call.name), ['backend', 'web']);
    });
  }

  for (const [which, sent] of Object.entries({ first: KEYS[0], second: KEYS[1] })) {
    test(`a brand whose zone sends the ${which} of the two keys of its .env deploys`, async (t) => {
      const { brand, env, asked } = stageKeyedBrand(t, { sent });

      const { code, printed } = await runCapturingLog(t, brand, { env });

      assert.strictEqual(code, undefined, printed);
      assert.ok(asked() > 0, 'Cloudflare was asked');
      assert.deepStrictEqual(readCalls(brand).map((call) => call.name), ['backend', 'web']);
    });
  }

  for (const [which, { reason, ...world }] of Object.entries({
    'there is no token to ask with': { reason: /CLOUDFLARE_TOKEN|Cloudflare token/i, token: false, cloudflare: LOST },
    'Cloudflare answers with an error': { reason: /Internal server error/, answers: { 'GET /zones/zone-1/dns_records': serverError } },
    'the token may not read the rules': { reason: /CLOUDFLARE_TOKEN|Authentication error/, answers: { 'GET /zones/zone-1/rulesets/phases/http_request_late_transform/entrypoint': forbidden } },
    'the connection to Cloudflare is lost': { reason: /fetch failed|ECONNRESET/, cloudflare: LOST },
  })) {
    test(`when ${which}, one line warns with the reason, and the deploy goes on`, async (t) => {
      const { brand, env } = stageKeyedBrand(t, world);

      const { code, lines, printed } = await runCapturingLog(t, brand, { env });

      assert.strictEqual(code, undefined, printed);
      assert.strictEqual(lines.filter((line) => line.includes('⚠') && reason.test(line)).length, 1, printed);
      assert.deepStrictEqual(readCalls(brand).map((call) => call.name), ['backend', 'web']);
    });
  }

  test('a deploy of the website alone closes no API, so Cloudflare is not asked', async (t) => {
    const { brand, env, asked } = stageKeyedBrand(t);

    const { code, printed } = await runCapturingLog(t, brand, { env, target: 'web' });

    assert.strictEqual(code, undefined, printed);
    assert.strictEqual(asked(), 0);
    assert.deepStrictEqual(readCalls(brand).map((call) => call.name), ['web']);
  });

  describe('a brand with a Firebase backend and a server of its own, whose zone sends no key', () => {
    /** That brand, its second backend `server`, whose own deploy leaves `shipped.txt` in its folder. */
    function stageWithServer(t) {
      const staged = stageKeyedBrand(t);
      const configPath = path.join(staged.brand, 'config', 'omega.json5');
      fs.writeFileSync(configPath, fs.readFileSync(configPath, 'utf8').replace('backend: { type: \'backend\' }', 'backend: { type: \'backend\', projectType: \'firebase\' }, server: { type: \'backend\', projectType: \'custom\' }'));
      jetpack.write(path.join(staged.brand, 'targets', 'server', 'package.json'), JSON.stringify({
        name: 'server', private: true, dependencies: { '@omega.js/backend': '*' }, scripts: { deploy: 'node -e "require(\'fs\').writeFileSync(\'shipped.txt\', \'\')"' },
      }));
      return staged;
    }

    test('a deploy of the server alone closes no API: Cloudflare is asked nothing, and the server ships', async (t) => {
      const { brand, env, asked } = stageWithServer(t);

      const { code, printed } = await runCapturingLog(t, brand, { env, target: 'server' });

      assert.strictEqual(code, undefined, printed);
      assert.strictEqual(asked(), 0);
      assert.ok(fs.existsSync(path.join(brand, 'targets', 'server', 'shipped.txt')), printed);
    });

    test('a deploy of the Firebase one would close it, so it ends first', async (t) => {
      const { brand, env } = stageWithServer(t);

      const { code, lines, printed } = await runCapturingLog(t, brand, { env, target: 'backend' });

      assert.strictEqual(code, 1, printed);
      assert.strictEqual(lines.filter((line) => line.includes(CLOSES)).length, 1, printed);
      assert.deepStrictEqual(readSequence(brand), []);
    });
  });

  // ─── Units ───────────────────────────────────────────────────────────────────
  test('selectTargets: full TARGET_ORDER, backend, web, then the rest', () => {
    const targets = [
      { name: 'desktop', target: 'desktop' },
      { name: 'web', target: 'web' },
      { name: 'extension', target: 'extension' },
      { name: 'backend', target: 'backend' },
    ];
    const { selected } = selectTargets({ targets });
    assert.deepStrictEqual(selected.map((entry) => entry.target), ['backend', 'web', 'extension', 'desktop']);
  });

  test('selectTargets: an unknown token throws — a matched subset is never returned', () => {
    const targets = [{ name: 'web', target: 'web' }];

    assert.throws(() => selectTargets({ targets, target: 'web,hosting' }), (error) => {
        assert.strictEqual(error.refusal, true);
        assert.match(error.message, /Unknown --target token "hosting": this brand's targets are web\. Nothing ran\./);
        return true;
      });

    assert.deepStrictEqual(selectTargets({ targets, target: 'web' }).selected.map((entry) => entry.name), ['web']);
  });

  test('buildForwardedFlags: values, booleans, --no- forms; brand-level keys consumed', () => {
    const flags = buildForwardedFlags({
      _: ['deploy'],
      target: 'web',
      'continue-on-error': true,
      continueOnError: true,
      'dry-run': true,
      dryRun: true,
      secrets: false,
      platforms: 'mac,win',
    });
    assert.deepStrictEqual(flags, ['--dry-run', '--no-secrets', '--platforms=mac,win']);
  });

  test('buildForwardedFlags: a kebab flag with a digit forwards once, its camel twin skipped', () => {
    assert.deepStrictEqual(buildForwardedFlags(parseArgv(['deploy', '--foo-2x=1'])), ['--foo-2x=1']);
  });

  test('buildForwardedFlags: a camel twin is skipped, a camel key with no dashed original forwards', () => {
    assert.deepStrictEqual(buildForwardedFlags({ 'dry-run': true, dryRun: true }), ['--dry-run']);
    assert.deepStrictEqual(buildForwardedFlags({ _: ['deploy'], dryRun: true }), ['--dryRun']);
  });

  test('buildForwardedFlags: the run\'s env never reaches a target\'s command line', () => {
    const flags = buildForwardedFlags({ _: ['deploy'], env: { STRIPE_SECRET_KEY: 'fixture-secret' }, platforms: 'mac' });

    assert.deepStrictEqual(flags, ['--platforms=mac']);
  });
});
