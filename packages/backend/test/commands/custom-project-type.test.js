/**
 * A backend target in CUSTOM-SERVER mode (`targets.backend.projectType:
 * 'custom'`): the SAME backend as an Express app on `PORT`, minus the FIREBASE
 * lane. The type comes from omega.json5; a custom boot loads no
 * `firebase-functions` and keeps every service; the Firebase-only verbs refuse,
 * naming their replacement lane; the verbs scaffold no Firebase-only artifact
 * and leave an authored one alone; `omega build` is unchanged; `omega test`
 * runs the suites with no emulator boot. Real temp targets, the real omega and
 * command classes, over stand-in cloud tools on PATH that note how they were run.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const { baseMissingKeys, registryFile } = require('../../dist/vendor/config/index.js');

const { isCustomProject, FIREBASE_ONLY_VERBS, FIREBASE_ONLY_SCAFFOLD, FIREBASE_ONLY_SETUP_CHECKS } = require('../../dist/cli/utils/project-type.js');
const frameworkPackage = require('../../package.json');
const BuildCommand = require('../../dist/cli/commands/build.js');
const DeployCommand = require('../../dist/cli/commands/deploy.js');
const DevCommand = require('../../dist/cli/commands/dev.js');
const EmulatorCommand = require('../../dist/cli/commands/emulator.js');
const ServeCommand = require('../../dist/cli/commands/serve.js');
const { ensureTargetOffline } = require('../lib/_ensure-target-offline.js');
const { stageFunctions } = require('../../dist/cli/utils/stage-functions.js');
const { getTests } = require('../../dist/cli/commands/setup-tests/index.js');
const { describe, test, mkTmp, writeTree, ownEnv, captureConsole, VERB_TIMEOUT, VERB_CASE_TIMEOUT } = require('@omega.js/backend/test');
const { backendTarget, runVerb } = require('../lib/_backend-target.js');
const { recordTools, NO_RECORDED_TOOLS } = require('../../dist/vendor/devkit/test/recorded-tools.js');

const OMEGA_PATH = require.resolve('../../dist/omega/index.js');
const Context = require('../../dist/omega/context.js');

/**
 * A backend target on disk: package.json, an authored src/, and a brand
 * config declaring the project type (omitted = the firebase default).
 */
function targetDir({ projectType }) {
  const dir = fs.realpathSync(mkTmp('omega-project-type-'));
  const backend = projectType ? { type: 'backend', projectType } : { type: 'backend' };

  // The peers declared, so the verb's alignment step installs nothing here
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'fixture-backend', version: '0.0.0', dependencies: frameworkPackage.peerDependencies }));
  fs.mkdirSync(path.join(dir, 'config'));
  fs.writeFileSync(path.join(dir, 'config', 'omega.json5'), JSON.stringify({
    brand: { id: 'fixture', name: 'Fixture Brand', url: 'https://fixture.test' },
    targets: { backend },
  }));
  fs.mkdirSync(path.join(dir, 'src'));
  fs.writeFileSync(path.join(dir, 'src', 'index.js'), '// fixture backend entry\n');

  return dir;
}

/** A `main` shaped like the CLI's, pointed at a fixture target, on an env of the case's own. */
function fakeMain(dir, argv, env) {
  return {
    firebaseProjectPath: dir,
    argv: { _: [], ...argv },
    options: {},
    env,
    testCount: 0,
    testTotal: 0,
  };
}

/** Run a command over stand-in cloud tools, with console.log/error captured and what it ran of those tools in `shell`. */
async function runCommand(t, CommandClass, dir, argv) {
  const lines = captureConsole(t, ['log', 'error']);
  const { env, ran } = recordTools({ firebase: {}, gcloud: {}, gh: {} });

  const exitCode = await new CommandClass(fakeMain(dir, argv, env)).execute();
  return { output: lines.join('\n'), shell: ran(), exitCode };
}

/**
 * The SCAFFOLD pass every verb runs: ensureTarget() writes the config
 * artifacts, then the stage builds dist/, the same pair `ensureStaged()`
 * makes. The CHECKS need a Firebase CLI and a network; which of them a custom
 * target even RUNS is its own case below.
 */
async function runSetupScaffold(dir) {
  const lines = [];
  const log = (message) => lines.push(String(message));

  await ensureTargetOffline({ projectDir: dir, log });
  stageFunctions({ projectDir: dir, log });

  return { output: lines.join('\n') };
}

/** The target checks a target actually runs, by class name, in order. */
function setupCheckNames(dir) {
  return getTests({ main: { firebaseProjectPath: dir } }).map((test) => test.constructor.name);
}

/**
 * Boot a REAL Omega instance against a fixture target, on an env of its own that
 * holds every required key, so the boot guard passes. The boot is the test-runner
 * boot (`runnerHost: true`); an option passed in still wins.
 */
function bootOmega(dir, options = {}) {
  const required = baseMissingKeys({}, { target: 'backend', verb: 'start' })
    .map(({ key }) => [key, process.env[key] || 'fixture-value']);

  delete require.cache[OMEGA_PATH];
  const { Omega } = require(OMEGA_PATH);

  try {
    return new Omega().initialize({ cwd: dir, runnerHost: true, env: ownEnv(Object.fromEntries(required)), ...options });
  } finally {
    delete require.cache[OMEGA_PATH];
  }
}

// The process services a consumer's routes reach for on the instance, and the
// request services every Context carries.
const PROCESS_SERVICES = ['utilities', 'email', 'ai'];
const REQUEST_SERVICES = ['user', 'usage', 'analytics', 'email', 'ai'];

describe("Backend custom-server mode: the config switch, the boot, and the Firebase-only verbs' refusal", () => {
  test('the project type comes from the brand config, firebase by default, and asking for it records no brand', () => {
    const env = ownEnv({ OMEGA_HOME: mkTmp('omega-project-type-home-') });

    assert.strictEqual(isCustomProject(targetDir({ projectType: 'custom' }), { env }), true);
    assert.strictEqual(isCustomProject(targetDir({ projectType: 'firebase' }), { env }), false);
    assert.strictEqual(isCustomProject(targetDir({}), { env }), false, 'an unset projectType is the Cloud Functions default');
    // The framework booting itself has no config at all, and is no custom backend
    assert.strictEqual(isCustomProject(mkTmp('omega-project-type-none-'), { env }), false);

    assert.strictEqual(fs.existsSync(registryFile({ env })), false);
  });

  test('a custom boot loads no firebase-functions, and every service still answers', () => {
    const customOmega = bootOmega(targetDir({ projectType: 'custom' }));
    assert.strictEqual(customOmega.options.projectType, 'custom', 'the config is the switch: no init flag needed');
    assert.strictEqual(customOmega.firebase.functions, null, 'custom mode must not load firebase-functions');

    const firebaseOmega = bootOmega(targetDir({}));
    assert.strictEqual(firebaseOmega.options.projectType, 'firebase');
    assert.ok(firebaseOmega.firebase.functions, 'firebase mode still loads firebase-functions');

    // The whole point of the mode: the SAME backend, minus the artifact.
    for (const [mode, instance] of [['custom', customOmega], ['firebase', firebaseOmega]]) {
      for (const service of PROCESS_SERVICES) {
        assert.strictEqual(typeof instance[service], 'object', `omega.${service} must work in ${mode} mode`);
      }
      assert.strictEqual(typeof instance.storage, 'function', `omega.storage() must work in ${mode} mode`);

      const ctx = new Context(instance);
      for (const service of REQUEST_SERVICES) {
        assert.strictEqual(typeof ctx[service], 'object', `ctx.${service} must work in ${mode} mode`);
      }
    }
    assert.ok(customOmega.config.brand.id, 'the config still resolves in custom mode');
  });

  test('an explicit initialize option still wins over the config', () => {
    const instance = bootOmega(targetDir({ projectType: 'custom' }), { projectType: 'firebase' });
    assert.strictEqual(instance.options.projectType, 'firebase', 'an explicit option is the caller saying so');
    assert.ok(instance.firebase.functions);
  });

  test('omega deploy refuses in custom mode: nothing is staged, nothing reaches firebase', { skip: NO_RECORDED_TOOLS }, async (t) => {
    const dir = targetDir({ projectType: 'custom' });
    const run = await runCommand(t, DeployCommand, dir);

    assert.deepStrictEqual(run.shell, [], 'a custom backend must never run `firebase deploy`');
    assert.strictEqual(run.exitCode, 1, 'a refused deploy must fail the process, never read green');
    assert.match(run.output, /custom/, 'the refusal must name the mode');
    assert.match(run.output, /deploy/, 'the refusal must name the lane that replaces it');
    assert.strictEqual(fs.existsSync(path.join(dir, 'dist')), false, 'the refusal comes BEFORE staging');
  });

  test('every Firebase-only verb refuses in custom mode, each naming its replacement lane', { skip: NO_RECORDED_TOOLS }, async (t) => {
    const dir = targetDir({ projectType: 'custom' });
    assert.deepStrictEqual(Object.keys(FIREBASE_ONLY_VERBS).sort(), ['deploy', 'dev', 'emulator', 'serve'], 'the refused verbs live in ONE table');

    for (const [CommandClass, verb] of [[DevCommand, 'dev'], [EmulatorCommand, 'emulator'], [ServeCommand, 'serve']]) {
      const run = await runCommand(t, CommandClass, dir);

      assert.deepStrictEqual(run.shell, [], `omega ${verb} must not reach the shell in custom mode`);
      assert.strictEqual(run.exitCode, 1, `omega ${verb} must fail the process in custom mode`);
      assert.match(run.output, /custom/, `omega ${verb} must name the mode`);
      assert.ok(run.output.includes(FIREBASE_ONLY_VERBS[verb]), `omega ${verb} must print its own replacement lane: ${run.output}`);
    }
  });

  for (const name of ['api', 'backend']) {
    test(`the refusal in a custom backend called ${name} points at targets.${name}, the entry its kind stands in`, { skip: NO_RECORDED_TOOLS }, async (t) => {
      const brand = writeTree({
        'config/omega.json5': `{ brand: { id: 'fixture', name: 'Fixture Brand' }, targets: { ${name}: { type: 'backend', projectType: 'custom' } } }`,
        [`targets/${name}/package.json`]: JSON.stringify({ name: `fixture-${name}`, version: '0.0.0', dependencies: frameworkPackage.peerDependencies }),
      }, 'omega-project-type-named-');

      const run = await runCommand(t, DeployCommand, path.join(brand, 'targets', name));

      assert.strictEqual(run.exitCode, 1, run.output);
      assert.ok(run.output.includes(`omega deploy: this backend runs \`projectType: 'custom'\` (config/omega.json5 → targets.${name})`), run.output);
    });
  }

  test('omega test runs the discovered suites with no boot', { timeout: VERB_CASE_TIMEOUT }, async () => {
    // No emulator, no hosting health check, no seeded accounts: the runner
    // goes straight to the project's suites, which pass or fail on their own
    const dir = backendTarget({
      'test/probe/trivial.test.js': "const { test } = require('@omega.js/backend/test');\ntest('trivial-case', () => {});\n",
    }, { custom: true });
    const run = await runVerb(dir, ['test/probe'], { timeout: VERB_TIMEOUT });

    assert.strictEqual(run.status, 0, run.output);
    assert.match(run.output, /✓ trivial-case/, 'the discovered suite ran and passed');
    assert.doesNotMatch(run.output, /Checking server health/, 'no hosting health check');
    assert.doesNotMatch(run.output, /rules roles/, 'no account setup');
  });

  test('a project _init.js setup runs once, before the first case, with the runner context', { timeout: VERB_CASE_TIMEOUT }, async () => {
    // The setup writes a marker; the case copies what it found to seen.json,
    // so the marker's presence is read at case time, not after the run.
    // Both stay inside the target's own test/ folder.
    const dir = backendTarget({
      'test/_init.js': [
        "import fs from 'node:fs';",
        "import path from 'node:path';",
        'export default ({ projectRoot, config }) => ({',
        '  accounts: [],',
        '  setup(ctx) {',
        "    const file = path.join(import.meta.dirname, 'init-marker.json');",
        "    const prior = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { count: 0 };",
        '    fs.writeFileSync(file, JSON.stringify({ keys: Object.keys(ctx).sort(), count: prior.count + 1 }));',
        '  },',
        '});',
        '',
      ].join('\n'),
      'test/probe/order.test.js': [
        "const fs = require('node:fs');",
        "const path = require('node:path');",
        "const { test } = require('@omega.js/backend/test');",
        "const testDir = path.join(__dirname, '..');",
        "test('reads-the-marker', () => {",
        "  const file = path.join(testDir, 'init-marker.json');",
        "  const seen = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;",
        "  fs.writeFileSync(path.join(testDir, 'seen.json'), JSON.stringify(seen));",
        '});',
        '',
      ].join('\n'),
    }, { custom: true });
    const run = await runVerb(dir, ['test/probe'], { timeout: VERB_TIMEOUT });
    assert.strictEqual(run.status, 0, run.output);

    const seen = JSON.parse(fs.readFileSync(path.join(dir, 'test', 'seen.json'), 'utf8'));
    assert.notStrictEqual(seen, null, 'the marker exists when the first case runs');
    assert.deepStrictEqual(seen.keys, ['accounts', 'admin', 'config', 'ctx', 'omega', 'projectRoot'], 'the setup ctx is the runner context');
    assert.strictEqual(seen.count, 1, 'setup ran once before the case');
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'test', 'init-marker.json'), 'utf8')).count, 1, 'and once in the whole run');
  });

  test('a project _init.js that throws on load fails the run naming it, and no case runs', { timeout: VERB_CASE_TIMEOUT }, async () => {
    const dir = backendTarget({
      'test/_init.js': "throw new Error('broken init');\nexport default () => ({});\n",
      'test/probe/never.test.js': [
        "const fs = require('node:fs');",
        "const path = require('node:path');",
        "const { test } = require('@omega.js/backend/test');",
        "test('never-runs', () => {",
        "  fs.writeFileSync(path.join(__dirname, 'ran.json'), 'true');",
        '});',
        '',
      ].join('\n'),
    }, { custom: true });
    const run = await runVerb(dir, ['test/probe'], { timeout: VERB_TIMEOUT });

    assert.strictEqual(run.status, 1, run.output);
    assert.match(run.output, /_init\.js/, 'the failure names the broken file');
    assert.strictEqual(fs.existsSync(path.join(dir, 'test', 'probe', 'ran.json')), false, 'no case runs after a broken init');
  });

  test('the brand-owned scripts are exactly the ones running a refused verb', async () => {
    // The list the manager walk and this framework's own scaffold
    // both read. It is DERIVED knowledge: a script key is the brand's in
    // custom mode precisely because the verb it runs refuses, so it must
    // never drift from the verb table beside it.
    const { CUSTOM_OWNED_SCRIPTS: projectScriptsCustomOwned, verbOfCommand: verbOf } = require('../../dist/cli/utils/project-type.js');
    const projectScripts = require('../../dist/vendor/devkit/verb-scripts.js').projectScripts(frameworkPackage);
    assert.strictEqual(frameworkPackage.projectScriptsCustomOwned, undefined, 'derived from FIREBASE_ONLY_VERBS, never hand-kept');
    assert.deepStrictEqual([...projectScriptsCustomOwned].sort(), ['deploy', 'start']);

    for (const key of projectScriptsCustomOwned) {
      assert.ok(projectScripts[key], `projectScriptsCustomOwned names ${key}, which the target scripts must carry`);
      assert.ok(FIREBASE_ONLY_VERBS[verbOf(projectScripts[key])], `\`${key}\` is only the brand's because \`omega ${verbOf(projectScripts[key])}\` refuses in custom mode`);
    }

    for (const [key, command] of Object.entries(projectScripts)) {
      if (projectScriptsCustomOwned.includes(key)) continue;
      assert.strictEqual(FIREBASE_ONLY_VERBS[verbOf(command)], undefined, `\`${key}\` runs a verb this mode refuses: it belongs in projectScriptsCustomOwned`);
    }
  });

  test('the verbs scaffold no Firebase-only file on a custom backend', async () => {
    const dir = targetDir({ projectType: 'custom' });
    const run = await runSetupScaffold(dir);

    for (const file of FIREBASE_ONLY_SCAFFOLD) {
      assert.strictEqual(fs.existsSync(path.join(dir, file)), false, `a custom backend has no Firebase lane, so the scaffold must not write ${file}: ${run.output}`);
    }
    assert.strictEqual(fs.existsSync(path.join(dir, 'dist', 'firestore.rules')), false, 'and no compiled rules artifact either: nothing deploys it');

    // What custom mode does NOT take away: the project id, the authored
    // entry, and the staged output every backend builds.
    assert.strictEqual(fs.existsSync(path.join(dir, '.firebaserc')), true, 'the project id is still the backend\'s: the admin SDK reads it in both modes');
    assert.strictEqual(fs.existsSync(path.join(dir, 'src', 'index.js')), true);
    assert.strictEqual(fs.existsSync(path.join(dir, 'dist', 'index.js')), true);
  });

  test('a firebase-mode backend scaffolds every one of them', async () => {
    const dir = targetDir({});
    const run = await runSetupScaffold(dir);

    for (const file of FIREBASE_ONLY_SCAFFOLD) {
      assert.strictEqual(fs.existsSync(path.join(dir, file)), true, `the default mode scaffolds ${file}: ${run.output}`);
    }
    assert.strictEqual(fs.existsSync(path.join(dir, 'dist', 'firestore.rules')), true, 'the stage compiles the artifact firebase.json points at');
  });

  test('the scaffold never rewrites what a custom project authored itself', async () => {
    const dir = targetDir({ projectType: 'custom' });
    const authored = { functions: { source: 'functions' }, hosting: { public: 'public' } };
    const authoredRules = "rules_version = '2';\nservice cloud.firestore {\n  match /databases/{database}/documents {\n    match /mine/{id} { allow read: if true; }\n  }\n}\n";

    // This brand runs custom mode AND keeps a firebase.json of its own (it
    // deploys rules by hand, say). Skipping is not deleting, and not migrating
    // it under the brand either.
    fs.writeFileSync(path.join(dir, 'firebase.json'), JSON.stringify(authored));
    fs.writeFileSync(path.join(dir, 'firestore.rules'), authoredRules);

    await runSetupScaffold(dir);

    assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'firebase.json'), 'utf8')), authored, 'an authored firebase.json is left exactly as it was');
    assert.strictEqual(fs.readFileSync(path.join(dir, 'firestore.rules'), 'utf8'), authoredRules);
  });

  test('the Firebase-only target checks are dropped in custom mode, and only those', async () => {
    const full = setupCheckNames(targetDir({}));
    const kept = setupCheckNames(targetDir({ projectType: 'custom' }));

    assert.strictEqual(kept.length, full.length - FIREBASE_ONLY_SETUP_CHECKS.length, 'every Firebase-only check, and no other, comes off the list');
    assert.deepStrictEqual(kept, full.filter((name) => kept.includes(name)), 'the surviving checks keep their order');

    // The two that matter most: one hard-FAILS a custom target ("this is
    // not a firebase project"), the other writes the emulator config.
    assert.strictEqual(kept.includes('IsFirebaseProjectTest'), false, 'a custom backend is not a broken Firebase project');
    assert.strictEqual(kept.includes('EmulatorConfigTest'), false, 'there is no emulator to configure');

    // Everything else is identical in both modes: that is the mode.
    for (const check of ['OmegaConfigTest', 'GitignoreTest', 'ServiceAccountTest', 'ProjectDirectoriesTest']) {
      assert.strictEqual(kept.includes(check), true, `${check} is not a Firebase-lane check`);
    }
  });

  test('omega build is unchanged: a custom backend stages src/ into dist/', { skip: NO_RECORDED_TOOLS }, async (t) => {
    const dir = targetDir({ projectType: 'custom' });
    const run = await runCommand(t, BuildCommand, dir);

    assert.strictEqual(fs.existsSync(path.join(dir, 'dist', 'index.js')), true, `the authored src/ should be staged: ${run.output}`);
    assert.strictEqual(fs.existsSync(path.join(dir, 'dist', 'package.json')), true, 'the staged manifest is the build output the manager checks for');
    assert.notStrictEqual(run.exitCode, 1, 'build is not a Firebase-only verb');
  });
});
