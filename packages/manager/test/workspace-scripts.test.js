/**
 * Workspace `scripts` ensure op + the package-scripts heal lib — a `deploy`
 * script is guaranteed and the legacy `start: 'omega'` shape migrates to the
 * dev-stack convention (`start: 'omega dev'` + `manage: 'omega'`), nothing
 * else is ever touched (the retired `omega-manager` bin name is not rewritten:
 * brands edit it by hand), and a converged file rewrites nothing (idempotence
 * proven by bytes).
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const scriptsOp = require('../src/services/workspace/ensure/scripts.js');
const { healPackageScripts, syncTargetScripts, DEPLOY_SCRIPT, START_SCRIPT, MANAGE_SCRIPT } = require('../src/lib/package-scripts.js');
const { projectScripts, verbScripts } = require('@omega.js/devkit/verb-scripts');

function tmpBrand(pkg) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mgr-ws-scripts-'));
  if (pkg !== undefined) {
    fs.writeFileSync(path.join(root, 'package.json'), typeof pkg === 'string' ? pkg : `${JSON.stringify(pkg, null, 2)}\n`);
  }
  return root;
}

function readPkg(root) {
  return JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
}

// ─── Target script sync (#675 cycle break, #689 one policy) ──────────────────

const { discoverTargets } = require('../src/lib/brand.js');

/**
 * Plant a target dir AND the brand declaration that types it (#886): the
 * fixture names each target for its own type, so `targets/<dir>` is
 * `targets.<dir>: { type: '<dir>' }` in the brand file.
 */
function plantTarget(root, dir, targetPkg, frameworkName, frameworkPkg) {
  const configPath = path.join(root, 'config', 'omega.json5');
  const declared = fs.existsSync(configPath) ? JSON.parse(fs.readFileSync(configPath, 'utf8')) : { brand: { id: 'fixture', name: 'Fixture', url: 'https://fixture.test' }, targets: {} };
  declared.targets[dir] = { type: dir };
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.writeFileSync(configPath, `${JSON.stringify(declared, null, 2)}\n`);

  const targetPath = path.join(root, 'targets', dir);
  fs.mkdirSync(targetPath, { recursive: true });
  if (targetPkg !== undefined) {
    fs.writeFileSync(path.join(targetPath, 'package.json'), typeof targetPkg === 'string' ? targetPkg : `${JSON.stringify(targetPkg, null, 2)}\n`);
  }
  if (frameworkName) {
    const fwDir = path.join(targetPath, 'node_modules', ...frameworkName.split('/'));
    fs.mkdirSync(fwDir, { recursive: true });
    fs.writeFileSync(path.join(fwDir, 'package.json'), `${JSON.stringify(frameworkPkg, null, 2)}\n`);
  }
  return targetPath;
}

// The op takes the runner's targets context (manage.js hands brand.targets to
// every workspace op) — the tests hand it the same discovery the runner uses.
const opInput = (root, extra) => ({ brandRoot: root, targets: discoverTargets(root), ...extra });

const ROOT_OK = { start: START_SCRIPT, manage: MANAGE_SCRIPT, deploy: DEPLOY_SCRIPT };

const FRAMEWORK_SCRIPTS = { start: 'omega serve', emulator: 'omega emulator', test: 'omega test' };

// A backend-shaped script map, the pure sync's fixture (the real backend's set
// is REAL_BACKEND below)
const BACKEND_PROJECT_SCRIPTS = {
  start: 'omega serve',
  deploy: 'omega deploy',
  emulator: 'omega emulator',
  test: "node --require ./test/_helpers/connect-trap.js --test 'test/_unit/**/*.test.js'",
  'test:static': 'npm test',
  'test:emulator': 'omega test',
};

// The real @omega.js/backend manifest and scaffold entry, for the op cases that hold its policy
// (the ensure-target door loads packages/backend/dist: it needs the backend's prepare to have run)
const REAL_BACKEND_DIR = path.join(__dirname, '..', '..', 'backend');
const REAL_BACKEND = require(path.join(REAL_BACKEND_DIR, 'package.json'));
const { CUSTOM_OWNED_SCRIPTS } = require('@omega.js/backend/ensure-target');

// ─── The retired `npx omega setup` migration (#707) ──────────────────────────

// A pre-#675 backend target verbatim: every framework script chained the
// command #675 retired, so the dev fan-out dies at `Unknown command "setup"`
const STALE_BACKEND_SCRIPTS = {
  start: 'npx omega setup && omega serve',
  deploy: 'npx omega setup && omega deploy',
  emulator: 'npx omega setup && omega emulator',
  test: "node --require ./test/_helpers/connect-trap.js --test 'test/_unit/**/*.test.js'",
  'test:static': 'npm test',
  'test:emulator': 'npx omega setup && omega test',
  setup: 'npx omega setup',
};

describe('workspace-scripts', () => {
  // ─── The heal lib (pure) ─────────────────────────────────────────────────────
  test('healPackageScripts: adds deploy when absent, keeps an existing deploy, never rewrites an unrelated value', () => {
    const healed = healPackageScripts({ scripts: { start: 'omega-manager', build: 'echo hi' } });
    assert.deepStrictEqual(healed.scripts, { start: 'omega-manager', build: 'echo hi', manage: MANAGE_SCRIPT, deploy: DEPLOY_SCRIPT }, 'the retired bin name is left verbatim — it is not the legacy shape this migration knows; manage is minted beside it');
    assert.deepStrictEqual(healed.changes, [`manage: '${MANAGE_SCRIPT}'`, `deploy: '${DEPLOY_SCRIPT}'`]);

    const kept = healPackageScripts({ scripts: { start: START_SCRIPT, manage: MANAGE_SCRIPT, deploy: 'my-own-deploy' } });
    assert.strictEqual(kept.scripts.deploy, 'my-own-deploy', 'an existing deploy script is never overwritten');
    assert.deepStrictEqual(kept.changes, []);
  });

  test('healPackageScripts: migrates the legacy `start: omega` shape to the dev stack + a manage script', () => {
    const migrated = healPackageScripts({
      scripts: { start: 'omega', dev: 'omega dev', deploy: DEPLOY_SCRIPT, pipeline: 'omega pipeline' },
    });
    assert.deepStrictEqual(migrated.scripts, {
      start: START_SCRIPT,
      dev: 'omega dev',
      deploy: DEPLOY_SCRIPT,
      pipeline: 'omega pipeline',
      manage: MANAGE_SCRIPT,
    }, 'npm start boots the dev stack; the bare manage cycle moves to `manage`; every other script survives');
    assert.deepStrictEqual(migrated.changes, [`start: '${START_SCRIPT}'`, `manage: '${MANAGE_SCRIPT}'`]);

    // Second pass over the migrated shape: nothing left to do
    assert.deepStrictEqual(healPackageScripts({ scripts: migrated.scripts }).changes, []);

    // An existing manage script is never overwritten
    const ownManage = healPackageScripts({ scripts: { start: 'omega', manage: 'my-own-manage', deploy: DEPLOY_SCRIPT } });
    assert.strictEqual(ownManage.scripts.manage, 'my-own-manage');
    assert.deepStrictEqual(ownManage.changes, [`start: '${START_SCRIPT}'`]);
  });

  test('healPackageScripts: migrates the legacy `manage: omega` to the named verb (#229), idempotently', () => {
    const migrated = healPackageScripts({
      scripts: { start: START_SCRIPT, manage: 'omega', deploy: DEPLOY_SCRIPT },
    });

    assert.strictEqual(MANAGE_SCRIPT, 'omega manage', 'a bare `omega` prints help now — the script must name the verb');
    assert.strictEqual(migrated.scripts.manage, MANAGE_SCRIPT);
    assert.deepStrictEqual(migrated.changes, [`manage: '${MANAGE_SCRIPT}'`]);

    // Second pass over the migrated shape: nothing left to do
    assert.deepStrictEqual(healPackageScripts({ scripts: migrated.scripts }).changes, []);

    // A brand that customized its manage script keeps it
    const own = healPackageScripts({ scripts: { start: START_SCRIPT, manage: 'node tools/manage.js', deploy: DEPLOY_SCRIPT } });
    assert.strictEqual(own.scripts.manage, 'node tools/manage.js');
    assert.deepStrictEqual(own.changes, []);
  });

  test('healPackageScripts: a customized start value is left alone; manage is still minted so the retry hints answer', () => {
    const custom = healPackageScripts({ scripts: { start: 'node server.js', deploy: DEPLOY_SCRIPT } });
    assert.deepStrictEqual(custom.scripts, { start: 'node server.js', deploy: DEPLOY_SCRIPT, manage: MANAGE_SCRIPT }, 'the customized start survives verbatim; the new manage key overwrites nothing');
    assert.deepStrictEqual(custom.changes, [`manage: '${MANAGE_SCRIPT}'`]);

    // Second pass: converged
    assert.deepStrictEqual(healPackageScripts({ scripts: custom.scripts }).changes, []);
  });

  // ─── The ensure op ───────────────────────────────────────────────────────────
  test('scripts op: heals a legacy brand root (deploy + the start/manage migration), leaves every other value verbatim', async () => {
    const root = tmpBrand({
      name: 'omegajs.dev',
      private: true,
      workspaces: ['targets/*'],
      scripts: {
        start: 'omega',
        dev: 'omega dev',
        pipeline: 'omega pipeline --require=analytics,disperse,update,bookmark',
      },
      devDependencies: { '@omega.js/manager': '*' },
    });

    const result = await scriptsOp({ brandRoot: root });
    assert.deepStrictEqual(result.output.scripts, {
      changed: [`start: '${START_SCRIPT}'`, `manage: '${MANAGE_SCRIPT}'`, `deploy: '${DEPLOY_SCRIPT}'`],
    });

    const pkg = readPkg(root);
    assert.deepStrictEqual(pkg.scripts, {
      start: START_SCRIPT,
      dev: 'omega dev',
      pipeline: 'omega pipeline --require=analytics,disperse,update,bookmark',
      manage: MANAGE_SCRIPT,
      deploy: DEPLOY_SCRIPT,
    });
    // Everything else survives verbatim
    assert.strictEqual(pkg.name, 'omegajs.dev');
    assert.deepStrictEqual(pkg.workspaces, ['targets/*']);
    assert.deepStrictEqual(pkg.devDependencies, { '@omega.js/manager': '*' });
  });

  test('scripts op: converged file is a no-op — null return, byte-identical bytes', async () => {
    const root = tmpBrand({ name: 'x', scripts: { start: START_SCRIPT, manage: MANAGE_SCRIPT, deploy: DEPLOY_SCRIPT } });

    const first = await scriptsOp({ brandRoot: root });
    assert.strictEqual(first, null);
    const before = fs.readFileSync(path.join(root, 'package.json'), 'utf8');

    // Heal then rerun — the second pass changes nothing (idempotence)
    const healRoot = tmpBrand({ name: 'y', scripts: { start: 'omega' } });
    await scriptsOp({ brandRoot: healRoot });
    const healedBytes = fs.readFileSync(path.join(healRoot, 'package.json'), 'utf8');
    assert.strictEqual(await scriptsOp({ brandRoot: healRoot }), null);
    assert.strictEqual(fs.readFileSync(path.join(healRoot, 'package.json'), 'utf8'), healedBytes);

    assert.strictEqual(fs.readFileSync(path.join(root, 'package.json'), 'utf8'), before);
  });

  test('scripts op: dry run plans and writes nothing', async () => {
    const root = tmpBrand({ name: 'x', scripts: { start: 'omega' } });
    const before = fs.readFileSync(path.join(root, 'package.json'), 'utf8');

    const result = await scriptsOp({ brandRoot: root, options: { dryRun: true } });
    assert.deepStrictEqual(result.output, { scripts: 'planned' });
    assert.strictEqual(fs.readFileSync(path.join(root, 'package.json'), 'utf8'), before);
  });

  test('scripts op: missing package.json is a note (structure scaffolds it), unparseable warns', async () => {
    const missing = await scriptsOp({ brandRoot: tmpBrand() });
    assert.deepStrictEqual(missing.output, { scripts: 'missing' });

    const broken = tmpBrand('{ not json');
    const warned = await scriptsOp({ brandRoot: broken });
    assert.strictEqual(warned.status, 'warned');
    assert.deepStrictEqual(warned.output, { scripts: 'unparseable' });
    assert.strictEqual(fs.readFileSync(path.join(broken, 'package.json'), 'utf8'), '{ not json', 'never touched');
  });

  test('scripts op is registered in the workspace OPERATIONS', () => {
    const { OPERATIONS } = require('../src/config.js');
    assert.ok(OPERATIONS.workspace.some((op) => op.name === 'scripts' && op.ensure === true));
  });

  test('syncTargetScripts: rewrites every standard key to its default, keeps every consumer-added key (#689)', () => {
    const synced = syncTargetScripts(
      { scripts: { test: 'node --test my-own', lint: 'eslint .' } },
      FRAMEWORK_SCRIPTS,
    );
    assert.deepStrictEqual(synced.scripts, {
      test: 'omega test',
      lint: 'eslint .',
      start: 'omega serve',
      emulator: 'omega emulator',
    }, 'a standard key is FRAMEWORK-owned — the hand-edited value is rewritten to the default; a key the framework never declares is the consumer\'s own');
    assert.deepStrictEqual(synced.changes, ["start: 'omega serve'", "emulator: 'omega emulator'", "test: 'omega test'"]);
    assert.deepStrictEqual(synced.skipped, []);

    // Converged: a second pass rewrites nothing
    assert.deepStrictEqual(syncTargetScripts({ scripts: synced.scripts }, FRAMEWORK_SCRIPTS).changes, []);
  });

  test('syncTargetScripts: brand-owned keys are never written and never scaffolded — reported as skipped (#689)', () => {
    const synced = syncTargetScripts(
      { scripts: { start: 'node server.js', test: 'node --test my-own' } },
      FRAMEWORK_SCRIPTS,
      ['start', 'emulator'],
    );
    assert.deepStrictEqual(synced.scripts, {
      start: 'node server.js',
      test: 'omega test',
    }, "the brand's own start survives verbatim, the missing emulator is never scaffolded, and the framework-owned test is rewritten");
    assert.deepStrictEqual(synced.changes, ["test: 'omega test'"]);
    assert.deepStrictEqual(synced.skipped, ['start', 'emulator'], 'the walk reports per key what it left to the brand');

    // Converged: a second pass rewrites nothing
    assert.deepStrictEqual(syncTargetScripts({ scripts: synced.scripts }, FRAMEWORK_SCRIPTS, ['start', 'emulator']).changes, []);
  });

  test('scripts op: a script-less scaffolded target gets its framework\'s scripts, the verb table\'s and its declared ones', async () => {
    const root = tmpBrand({ name: 'fresh-brand', workspaces: ['targets/*'], scripts: ROOT_OK });
    const framework = { name: '@omega.js/backend', projectScripts: { start: 'omega serve', emulator: 'omega emulator' } };
    plantTarget(root, 'backend',
      { name: 'fresh-brand-backend', version: '0.0.1', private: true, dependencies: { '@omega.js/backend': '*' } },
      '@omega.js/backend',
      framework);

    const result = await scriptsOp(opInput(root));
    const expected = projectScripts(framework);
    assert.deepStrictEqual(result.output.targetScripts.backend, Object.entries(expected).map(([key, value]) => `${key}: '${value}'`));

    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'targets', 'backend', 'package.json'), 'utf8'));
    assert.deepStrictEqual(pkg.scripts, expected);
    assert.strictEqual(pkg.scripts.emulator, 'omega emulator', 'the dev fan-out leg exists before any verb ever ran');
    assert.strictEqual(pkg.scripts.deploy, 'omega deploy', 'and so does every verb script the table derives');
    assert.strictEqual(pkg.name, 'fresh-brand-backend', 'everything else survives verbatim');

    // Second pass: converged, byte-identical
    const bytes = fs.readFileSync(path.join(root, 'targets', 'backend', 'package.json'), 'utf8');
    assert.strictEqual(await scriptsOp(opInput(root)), null);
    assert.strictEqual(fs.readFileSync(path.join(root, 'targets', 'backend', 'package.json'), 'utf8'), bytes);
  });

  test('scripts op: the walk OVERWRITES a hand-edited standard script back to the default, one policy with the verbs (#689)', async () => {
    const root = tmpBrand({ name: 'b', workspaces: ['targets/*'], scripts: ROOT_OK });
    plantTarget(root, 'web',
      { name: 'b-web', scripts: { start: 'node my-own-dev.js', build: 'echo mine', lint: 'eslint .' } },
      '@omega.js/web',
      { name: '@omega.js/web', projectScripts: { start: 'omega dev' } });

    const result = await scriptsOp(opInput(root));
    assert.ok(result.output.targetScripts.web.includes("start: 'omega dev'"));
    assert.ok(result.output.targetScripts.web.includes("build: 'omega build'"));
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'targets', 'web', 'package.json'), 'utf8'));
    assert.strictEqual(pkg.scripts.start, 'omega dev', 'the framework owns its own script keys: an edited one is rewritten, hooks are the customization seam');
    assert.strictEqual(pkg.scripts.build, 'omega build', 'a derived verb script is framework-owned the same way');
    assert.strictEqual(pkg.scripts.lint, 'eslint .', 'a key the framework never writes is the consumer\'s own');

    // Second pass: converged, byte-identical
    const bytes = fs.readFileSync(path.join(root, 'targets', 'web', 'package.json'), 'utf8');
    assert.strictEqual(await scriptsOp(opInput(root)), null);
    assert.strictEqual(fs.readFileSync(path.join(root, 'targets', 'web', 'package.json'), 'utf8'), bytes);
  });

  test('scripts op: an uninstalled framework is skipped quietly; one that declares no projectScripts still gets its verb scripts', async () => {
    const root = tmpBrand({ name: 'c', workspaces: ['targets/*'], scripts: ROOT_OK });
    plantTarget(root, 'backend', { name: 'c-backend' }); // no node_modules at all
    plantTarget(root, 'web', { name: 'c-web' }, '@omega.js/web', { name: '@omega.js/web' }); // no projectScripts

    const result = await scriptsOp(opInput(root));
    assert.deepStrictEqual(Object.keys(result.output.targetScripts), ['web'], 'the uninstalled backend has nothing to heal from');
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'targets', 'web', 'package.json'), 'utf8'));
    assert.deepStrictEqual(pkg.scripts, verbScripts('@omega.js/web'));
  });

  test('scripts op: a custom TARGET owns every script — no framework maps to it, so it is skipped whole (#603)', async () => {
    const root = tmpBrand({ name: 'e', workspaces: ['targets/*'], scripts: ROOT_OK });
    const serverPath = plantTarget(root, 'server', { name: 'e-server', scripts: {} });
    const before = fs.readFileSync(path.join(serverPath, 'package.json'), 'utf8');

    // Hand-built entry: a custom target carries target null (#603)
    const result = await scriptsOp({
      brandRoot: root,
      targets: [{ name: 'server', dir: 'targets/server', path: serverPath, target: null, custom: true }],
    });
    assert.strictEqual(result, null, 'skipped — converged');
    assert.strictEqual(fs.readFileSync(path.join(serverPath, 'package.json'), 'utf8'), before);
  });

  test('scripts op: a custom-server backend is PER-KEY: the framework-owned subset syncs, its own verbs are left alone (#689)', async () => {
    const root = tmpBrand({ name: 'e2', workspaces: ['targets/*'], scripts: ROOT_OK });
    const backendPath = plantTarget(root, 'backend',
      { name: 'e2-backend', dependencies: { '@omega.js/backend': '*' }, scripts: { start: 'node server.js', test: 'echo stale', render: 'render deploy' } },
      '@omega.js/backend',
      REAL_BACKEND);
    // The installed backend's scaffold entry names its brand-owned scripts
    const door = path.join(backendPath, 'node_modules', '@omega.js', 'backend', REAL_BACKEND.exports['./ensure-target']);
    fs.mkdirSync(path.dirname(door), { recursive: true });
    fs.writeFileSync(door, `module.exports = require(${JSON.stringify(require.resolve('@omega.js/backend/ensure-target'))});\n`);

    // A custom-server backend carries projectType 'custom' (#584)
    const entries = [{ name: 'backend', dir: 'targets/backend', path: backendPath, target: 'backend', projectType: 'custom' }];
    const result = await scriptsOp({ brandRoot: root, targets: entries });

    const owned = Object.entries(projectScripts(REAL_BACKEND)).filter(([key]) => !CUSTOM_OWNED_SCRIPTS.includes(key));
    assert.deepStrictEqual(result.output.targetScripts.backend.sort(), owned.map(([key, value]) => `${key}: '${value}'`).sort(), 'only the keys whose verbs still work in custom mode are written');

    const pkg = JSON.parse(fs.readFileSync(path.join(backendPath, 'package.json'), 'utf8'));
    assert.strictEqual(pkg.scripts.start, 'node server.js', 'the brand names its own server command (#584)');
    assert.deepStrictEqual([...CUSTOM_OWNED_SCRIPTS].sort(), ['deploy', 'start'], 'the keys whose verbs this mode refuses');
    assert.strictEqual(pkg.scripts.deploy, undefined, 'deploy runs a verb this mode refuses: brand-owned, never scaffolded');
    assert.strictEqual(pkg.scripts.test, 'omega test', 'a hand-edited framework-owned key is rewritten to the default: test runs in custom mode');
    assert.strictEqual(pkg.scripts.indexes, 'omega indexes', 'a derived verb that works in this mode is framework-owned');
    assert.strictEqual(pkg.scripts.render, 'render deploy', 'a consumer-added key is untouched');

    // Second pass: converged, byte-identical
    const bytes = fs.readFileSync(path.join(backendPath, 'package.json'), 'utf8');
    assert.strictEqual(await scriptsOp({ brandRoot: root, targets: entries }), null);
    assert.strictEqual(fs.readFileSync(path.join(backendPath, 'package.json'), 'utf8'), bytes);
  });

  test('scripts op: an unparseable target manifest WARNS the run instead of reporting converged', async () => {
    const root = tmpBrand({ name: 'f', workspaces: ['targets/*'], scripts: ROOT_OK });
    const targetPath = plantTarget(root, 'web', '{ not json',
      '@omega.js/web',
      { name: '@omega.js/web', projectScripts: { start: 'omega dev' } });

    const result = await scriptsOp(opInput(root));
    assert.strictEqual(result.status, 'warned');
    assert.match(result.reason, /targets\/web\/package\.json doesn't parse/);
    assert.strictEqual(fs.readFileSync(path.join(targetPath, 'package.json'), 'utf8'), '{ not json', 'never touched');
  });

  test('scripts op: a dry run whose only finding is an unreadable target manifest reports warned, never an empty plan', async () => {
    const root = tmpBrand({ name: 'f-dry', workspaces: ['targets/*'], scripts: ROOT_OK });
    plantTarget(root, 'web', '{ not json',
      '@omega.js/web',
      { name: '@omega.js/web', projectScripts: { start: 'omega dev' } });

    // There is nothing to PLAN (no heal, no sync), so the dry run reports exactly
    // what a real run would rather than a plan with no parts in it.
    const result = await scriptsOp(opInput(root, { options: { dryRun: true } }));
    assert.strictEqual(result.status, 'warned');
    assert.match(result.reason, /targets\/web\/package\.json doesn't parse/);
  });

  test('syncTargetScripts: rewrites pre-#675 `npx omega setup` residue to the manifest value, drops the retired key', () => {
    const healed = syncTargetScripts({ scripts: { ...STALE_BACKEND_SCRIPTS } }, BACKEND_PROJECT_SCRIPTS);

    assert.deepStrictEqual(healed.scripts, BACKEND_PROJECT_SCRIPTS, 'every stale value takes its manifest value; `setup` (no manifest entry, nothing left to run) goes');
    assert.strictEqual(JSON.stringify(healed.scripts).includes('omega setup'), false, 'the boot-after-walk proof: no script still names the retired command');
    assert.deepStrictEqual(healed.changes, [
      "start: 'omega serve' (was 'npx omega setup')",
      "deploy: 'omega deploy' (was 'npx omega setup')",
      "emulator: 'omega emulator' (was 'npx omega setup')",
      "test:emulator: 'omega test' (was 'npx omega setup')",
      "setup: removed (was 'npx omega setup')",
    ]);

    // One-time: the healed shape matches nothing on a second pass
    assert.deepStrictEqual(syncTargetScripts({ scripts: healed.scripts }, BACKEND_PROJECT_SCRIPTS).changes, []);
  });

  test('syncTargetScripts: a mid-chain retired leg loses just that leg when the manifest no longer names the key', () => {
    // The pre-#675 desktop/extension shape — the retired command sat between two
    // live ones, and the key can outlive the manifest declaration
    const healed = syncTargetScripts(
      { scripts: { bundle: 'omega clean && npx omega setup && npm run gulp --' } },
      { start: 'omega clean && npm run gulp --' },
    );
    assert.strictEqual(healed.scripts.bundle, 'omega clean && npm run gulp --', 'the consumer-named key keeps its own chain minus the retired leg');
    assert.deepStrictEqual(healed.changes, [
      "bundle: 'omega clean && npm run gulp --' (was 'npx omega setup')",
      "start: 'omega clean && npm run gulp --'",
    ]);

    assert.deepStrictEqual(syncTargetScripts({ scripts: healed.scripts }, { start: 'omega clean && npm run gulp --' }).changes, []);
  });

  test('syncTargetScripts: a value that never named the retired command is not MIGRATED — the standard keys still sync (#689)', () => {
    const healed = syncTargetScripts(
      { scripts: { start: 'node my-own-dev.js', emulator: 'npx omega emulator --only firestore', setups: 'npx omega setups' } },
      BACKEND_PROJECT_SCRIPTS,
    );
    assert.strictEqual(healed.scripts.start, BACKEND_PROJECT_SCRIPTS.start, 'a standard key is framework-owned in every mode but custom');
    assert.strictEqual(healed.scripts.emulator, BACKEND_PROJECT_SCRIPTS.emulator, 'a customized flag on a standard key goes too — hooks are the seam');
    assert.strictEqual(healed.scripts.setups, 'npx omega setups', 'a different command that merely starts the same way survives');
    assert.strictEqual(healed.changes.some((c) => c.includes("(was 'npx omega setup')")), false, 'nothing migrated');
  });

  test('scripts op: a pre-#675 target is healed on the walk — the boot leg lives again, idempotently', async () => {
    const root = tmpBrand({ name: 'legacy-brand', workspaces: ['targets/*'], scripts: ROOT_OK });
    plantTarget(root, 'backend',
      { name: 'legacy-brand-backend', version: '0.0.1', private: true, scripts: { ...STALE_BACKEND_SCRIPTS } },
      '@omega.js/backend',
      { name: '@omega.js/backend', projectScripts: BACKEND_PROJECT_SCRIPTS });

    const result = await scriptsOp(opInput(root));
    const migrated = result.output.targetScripts.backend.filter((change) => change.endsWith("(was 'npx omega setup')"));
    assert.deepStrictEqual(migrated, [
      "start: 'omega serve' (was 'npx omega setup')",
      "deploy: 'omega deploy' (was 'npx omega setup')",
      "emulator: 'omega emulator' (was 'npx omega setup')",
      "test:emulator: 'omega test' (was 'npx omega setup')",
      "setup: removed (was 'npx omega setup')",
    ]);

    const manifestPath = path.join(root, 'targets', 'backend', 'package.json');
    const pkg = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    assert.strictEqual(pkg.scripts.emulator, 'omega emulator', 'the dev fan-out leg no longer runs the retired command');
    assert.strictEqual(JSON.stringify(pkg.scripts).includes('omega setup'), false);
    assert.strictEqual(pkg.name, 'legacy-brand-backend', 'everything else survives verbatim');

    // Second pass: converged, byte-identical
    const bytes = fs.readFileSync(manifestPath, 'utf8');
    assert.strictEqual(await scriptsOp(opInput(root)), null);
    assert.strictEqual(fs.readFileSync(manifestPath, 'utf8'), bytes);
  });

  test('scripts op: dry run plans the target heal and writes nothing', async () => {
    const root = tmpBrand({ name: 'd', workspaces: ['targets/*'], scripts: ROOT_OK });
    const targetPath = plantTarget(root, 'backend',
      { name: 'd-backend' },
      '@omega.js/backend',
      { name: '@omega.js/backend', projectScripts: { emulator: 'omega emulator' } });
    const before = fs.readFileSync(path.join(targetPath, 'package.json'), 'utf8');

    const result = await scriptsOp(opInput(root, { options: { dryRun: true } }));
    assert.deepStrictEqual(result.output.targetScripts, 'planned');
    assert.strictEqual(fs.readFileSync(path.join(targetPath, 'package.json'), 'utf8'), before);
  });
});
