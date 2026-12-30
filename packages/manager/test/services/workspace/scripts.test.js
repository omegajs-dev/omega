/**
 * Workspace `scripts` ensure op + the package-scripts heal lib: a missing
 * `manage` and `deploy` script is minted, no existing value is ever rewritten,
 * a target's framework keys take their framework values while every other key
 * is the brand's own, and a converged file rewrites nothing (idempotence
 * proven by bytes).
 */
const assert = require('node:assert/strict');
const { describe, test, mkTmp, captureConsole } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');
const jetpack = require('fs-jetpack');
const { writeJson } = require('@omega.js/devkit/write-json');
const { wordsAfter } = require('../../lib/changes.js');

const scriptsOp = require('../../../src/services/workspace/ensure/scripts.js');
const { healPackageScripts, syncTargetScripts, DEPLOY_SCRIPT, START_SCRIPT, MANAGE_SCRIPT } = require('../../../src/lib/package-scripts.js');
const { projectScripts, verbScripts } = require('@omega.js/devkit/verb-scripts');

function tmpBrand(pkg) {
  const root = mkTmp('mgr-ws-scripts-');
  if (pkg !== undefined) {
    fs.writeFileSync(path.join(root, 'package.json'), typeof pkg === 'string' ? pkg : `${JSON.stringify(pkg, null, 2)}\n`);
  }
  return root;
}

function readPkg(root) {
  return JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
}

// ─── Target script sync ──────────────────────────────────────────────────────

const { discoverTargets } = require('../../../src/lib/brand.js');

/**
 * Plant a target dir AND the brand declaration that types it: the
 * fixture names each target for its own type, so `targets/<dir>` is
 * `targets.<dir>: { type: '<dir>' }` in the brand file.
 */
function plantTarget(root, dir, targetPkg, frameworkName, frameworkPkg) {
  const configPath = path.join(root, 'config', 'omega.json5');
  const declared = fs.existsSync(configPath) ? JSON.parse(fs.readFileSync(configPath, 'utf8')) : { brand: { id: 'fixture', name: 'Fixture', url: 'https://fixture.test' }, targets: {} };
  declared.targets[dir] = { type: dir };
  writeJson(configPath, declared);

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
const REAL_BACKEND_DIR = path.join(__dirname, '..', '..', '..', '..', 'backend');
const REAL_BACKEND = require(path.join(REAL_BACKEND_DIR, 'package.json'));
const { CUSTOM_OWNED_SCRIPTS } = require('@omega.js/backend/ensure-target');

/** Put the real backend in `dir`'s node_modules, as an install has it: its manifest, and its scaffold entry, which names the brand-owned scripts. */
function installBackend(dir) {
  const pkgDir = path.join(dir, 'node_modules', '@omega.js', 'backend');
  writeJson(path.join(pkgDir, 'package.json'), REAL_BACKEND);
  jetpack.write(path.join(pkgDir, REAL_BACKEND.exports['./ensure-target']), `module.exports = require(${JSON.stringify(require.resolve('@omega.js/backend/ensure-target'))});\n`);
}

// What a server of the brand's own is started and shipped with, and what stood in its Firebase backend
const OWN_SERVER = { start: 'node server.js', deploy: 'render deploys create' };
const OWN_API = { start: 'node old-start.js', deploy: 'node old-deploy.js' };

/** A brand with a backend on Firebase, `api`, and a server of its own, `server`, declared in this `order`, each with a start and a deploy of its own. */
function plantTwoKinds(order) {
  const entries = { api: { type: 'backend' }, server: { type: 'backend', projectType: 'custom' } };
  const scripts = { api: OWN_API, server: OWN_SERVER };
  const root = tmpBrand({ name: 'two-kinds', workspaces: ['targets/*'], scripts: ROOT_OK });

  writeJson(path.join(root, 'config', 'omega.json5'), {
    brand: { id: 'fixture', name: 'Fixture', url: 'https://fixture.test' },
    targets: Object.fromEntries(order.map((name) => [name, entries[name]])),
  });
  for (const name of order) writeJson(path.join(root, 'targets', name, 'package.json'), { name, dependencies: { '@omega.js/backend': '*' }, scripts: scripts[name] });
  installBackend(root);

  return root;
}

describe('workspace-scripts', () => {
  // ─── The heal lib (pure) ─────────────────────────────────────────────────────
  test('healPackageScripts: adds deploy when absent, keeps an existing deploy, never rewrites an unrelated value', () => {
    const healed = healPackageScripts({ scripts: { start: 'omega-manager', build: 'echo hi' } });
    assert.deepStrictEqual(healed.scripts, { start: 'omega-manager', build: 'echo hi', manage: MANAGE_SCRIPT, deploy: DEPLOY_SCRIPT }, 'an existing start is never rewritten; manage is minted beside it');
    assert.deepStrictEqual(healed.changes, [`manage: '${MANAGE_SCRIPT}'`, `deploy: '${DEPLOY_SCRIPT}'`]);

    const kept = healPackageScripts({ scripts: { start: START_SCRIPT, manage: MANAGE_SCRIPT, deploy: 'my-own-deploy' } });
    assert.strictEqual(kept.scripts.deploy, 'my-own-deploy', 'an existing deploy script is never overwritten');
    assert.deepStrictEqual(kept.changes, []);
  });

  test('healPackageScripts: a customized start value is left alone; manage is still minted so the retry hints answer', () => {
    const custom = healPackageScripts({ scripts: { start: 'node server.js', deploy: DEPLOY_SCRIPT } });
    assert.deepStrictEqual(custom.scripts, { start: 'node server.js', deploy: DEPLOY_SCRIPT, manage: MANAGE_SCRIPT }, 'the customized start survives verbatim; the new manage key overwrites nothing');
    assert.deepStrictEqual(custom.changes, [`manage: '${MANAGE_SCRIPT}'`]);

    // Second pass: converged
    assert.deepStrictEqual(healPackageScripts({ scripts: custom.scripts }).changes, []);
  });

  // ─── The ensure op ───────────────────────────────────────────────────────────
  test('scripts op: mints a missing deploy and rewrites no value, `omega` start and manage included', async () => {
    const root = tmpBrand({
      name: 'omegajs.dev',
      private: true,
      workspaces: ['targets/*'],
      scripts: {
        start: 'omega',
        manage: 'omega',
        pipeline: 'omega pipeline --require=analytics,disperse,update,bookmark',
      },
      devDependencies: { '@omega.js/manager': '*' },
    });

    const result = await scriptsOp({ brandRoot: root });
    assert.deepStrictEqual(result.output.scripts, { changed: [`deploy: '${DEPLOY_SCRIPT}'`] });

    const pkg = readPkg(root);
    assert.deepStrictEqual(pkg.scripts, {
      start: 'omega',
      manage: 'omega',
      pipeline: 'omega pipeline --require=analytics,disperse,update,bookmark',
      deploy: DEPLOY_SCRIPT,
    });

    const noManage = tmpBrand({ name: 'y', scripts: { start: 'omega', deploy: DEPLOY_SCRIPT } });
    await scriptsOp({ brandRoot: noManage });
    assert.strictEqual(readPkg(noManage).scripts.manage, 'omega manage');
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
    const { OPERATIONS } = require('../../../src/config.js');
    assert.ok(OPERATIONS.workspace.some((op) => op.name === 'scripts' && op.ensure === true));
  });

  test('syncTargetScripts: rewrites every standard key to its default, keeps every consumer-added key', () => {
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

  test('syncTargetScripts: brand-owned keys are never written and never scaffolded — reported as skipped', () => {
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

  test('scripts op: the walk OVERWRITES a hand-edited standard script back to the default, one policy with the verbs', async () => {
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

  test('scripts op: a custom TARGET owns every script — no framework maps to it, so it is skipped whole', async () => {
    const root = tmpBrand({ name: 'e', workspaces: ['targets/*'], scripts: ROOT_OK });
    const serverPath = plantTarget(root, 'server', { name: 'e-server', scripts: {} });
    const before = fs.readFileSync(path.join(serverPath, 'package.json'), 'utf8');

    // Hand-built entry: a custom target carries target null
    const result = await scriptsOp({
      brandRoot: root,
      targets: [{ name: 'server', dir: 'targets/server', path: serverPath, target: null, custom: true }],
    });
    assert.strictEqual(result, null, 'skipped — converged');
    assert.strictEqual(fs.readFileSync(path.join(serverPath, 'package.json'), 'utf8'), before);
  });

  test('scripts op: a custom-server backend is PER-KEY: the framework-owned subset syncs, its own verbs are left alone', async () => {
    const root = tmpBrand({ name: 'e2', workspaces: ['targets/*'], scripts: ROOT_OK });
    const backendPath = plantTarget(root, 'backend',
      { name: 'e2-backend', dependencies: { '@omega.js/backend': '*' }, scripts: { start: 'node server.js', test: 'echo stale', render: 'render deploy' } });
    installBackend(backendPath);

    // A custom-server backend carries projectType 'custom'
    const entries = [{ name: 'backend', dir: 'targets/backend', path: backendPath, target: 'backend', projectType: 'custom' }];
    const result = await scriptsOp({ brandRoot: root, targets: entries });

    const owned = Object.entries(projectScripts(REAL_BACKEND)).filter(([key]) => !CUSTOM_OWNED_SCRIPTS.includes(key));
    assert.deepStrictEqual(result.output.targetScripts.backend.sort(), owned.map(([key, value]) => `${key}: '${value}'`).sort(), 'only the keys whose verbs still work in custom mode are written');

    const pkg = JSON.parse(fs.readFileSync(path.join(backendPath, 'package.json'), 'utf8'));
    assert.strictEqual(pkg.scripts.start, 'node server.js', 'the brand names its own server command');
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

  for (const order of [['api', 'server'], ['server', 'api']]) {
    test(`scripts op: with one backend of each kind, ${order[0]} declared first, the server keeps its start and deploy and the Firebase one gets omega's; a dry run plans the same`, async (t) => {
      const root = plantTwoKinds(order);
      const scriptsOf = (name) => JSON.parse(fs.readFileSync(path.join(root, 'targets', name, 'package.json'), 'utf8')).scripts;
      const startAndDeploy = (name) => ({ start: scriptsOf(name).start, deploy: scriptsOf(name).deploy });
      const lines = captureConsole(t);

      await scriptsOp(opInput(root, { options: { dryRun: true } }));

      const plan = wordsAfter('Dry run: would ', lines).join('\n');
      const planned = (name) => plan.split('; ').find((part) => part.startsWith(`sync targets/${name} `)) ?? '';
      for (const line of ["start: 'omega dev'", "deploy: 'omega deploy'"]) {
        assert.ok(planned('api').includes(line), plan);
        assert.ok(!planned('server').includes(line), plan);
      }
      assert.deepStrictEqual([startAndDeploy('api'), startAndDeploy('server')], [OWN_API, OWN_SERVER], 'the plan wrote nothing');

      await scriptsOp(opInput(root));

      assert.deepStrictEqual(startAndDeploy('api'), { start: 'omega dev', deploy: 'omega deploy' });
      assert.deepStrictEqual(startAndDeploy('server'), OWN_SERVER);
      assert.strictEqual(scriptsOf('server').build, 'omega build', 'a script whose verb a server runs too is omega\'s in both');
    });
  }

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

  test('scripts op: a key of the brand\'s own holding an `npx omega setup` leg stays byte for byte; a framework key holding one takes its value', async () => {
    const root = tmpBrand({ name: 'b', workspaces: ['targets/*'], scripts: ROOT_OK });
    plantTarget(root, 'backend',
      { name: 'b-backend', version: '0.0.1', private: true, scripts: { 'seed:local': 'npx omega setup && node x.js', emulator: 'npx omega setup && omega emulator' } },
      '@omega.js/backend',
      { name: '@omega.js/backend', projectScripts: BACKEND_PROJECT_SCRIPTS });

    await scriptsOp(opInput(root));

    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'targets', 'backend', 'package.json'), 'utf8'));
    assert.strictEqual(pkg.scripts['seed:local'], 'npx omega setup && node x.js');
    assert.strictEqual(pkg.scripts.emulator, BACKEND_PROJECT_SCRIPTS.emulator);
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
