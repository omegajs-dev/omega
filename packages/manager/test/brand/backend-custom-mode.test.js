/**
 * A backend target in CUSTOM-SERVER mode, from the manager's side.
 *
 * `targets.backend.projectType: 'custom'` is the same @omega.js/backend running as
 * an Express app on `PORT` for a container host. The Firebase-only verbs refuse in
 * that mode, so the brand owns the `deploy` and `start` scripts that replace them.
 *
 * Not to be confused with `type: 'custom'`: that is a target no framework owns.
 * Each backend's kind is the config loader's own answer for it, so a brand may have
 * one of each. Real brand monorepos on disk; no script is ever spawned.
 */
const assert = require('node:assert/strict');
const { describe, test, mkTmp, writeTree, ownEnv, captureConsole } = require('@omega.js/devkit/test');
const { join } = require('node:path');
const jetpack = require('fs-jetpack');

// A call that missed its `env` reaches no real `claude` or `gh`, and no real ~/.omega
require('../lib/machine-floor.js');

const { discoverTargets, loadBrand } = require('../../src/lib/brand.js');
const { resolveTargetRun } = require('../../src/lib/framework-bin.js');
const devCommand = require('../../src/commands/dev.js');
const { checkTargetFiles } = require('../../src/services/testing/lib/checks.js');
const { companyMachine } = require('../lib/company-machine.js');

const BASE = { brand: { id: 'b', name: 'B', url: 'https://b.test' } };

/**
 * A brand monorepo with a web and a backend target, the backend declaring
 * `projectType` (omitted = the firebase default) and carrying `scripts`.
 */
function makeBrand({ projectType, scripts = {}, files = {} } = {}) {
  const root = mkTmp('omega-backend-mode-');
  const backend = { type: 'backend', ...(projectType ? { projectType } : {}) };

  jetpack.write(join(root, 'config', 'omega.json5'), JSON.stringify({ ...BASE, targets: { web: { type: 'web' }, backend } }, null, 2));
  jetpack.write(join(root, 'package.json'), { name: 'b', workspaces: ['targets/*'] });
  jetpack.write(join(root, 'targets', 'web', 'package.json'), { name: 'web', dependencies: { '@omega.js/web': '*' } });
  jetpack.write(join(root, 'targets', 'backend', 'package.json'), {
    name: 'backend',
    dependencies: { '@omega.js/backend': '*' },
    scripts,
  });

  for (const [relative, contents] of Object.entries(files)) {
    jetpack.write(join(root, relative), contents);
  }

  return root;
}

const backendEntry = (root) => discoverTargets(root).find((entry) => entry.target === 'backend');

/** How each backend among discoverTargets' entries runs, by its name. */
const kindsOf = (entries) => Object.fromEntries(entries.filter(({ target }) => target === 'backend').map(({ name, projectType }) => [name, projectType]));

/** A brand with a backend on Firebase, `api`, and a server of its own, `server`, declared in this `order`, each with its `scripts`. */
function twoKinds(order, scripts = {}) {
  const entries = { api: { type: 'backend' }, server: { type: 'backend', projectType: 'custom' } };

  return writeTree({
    'config/omega.json5': JSON.stringify({ ...BASE, targets: Object.fromEntries(order.map((name) => [name, entries[name]])) }),
    ...Object.fromEntries(order.map((name) => [`targets/${name}/package.json`, JSON.stringify({ name, dependencies: { '@omega.js/backend': '*' }, scripts: scripts[name] })])),
  }, 'omega-backend-kinds-');
}

// Each place a brand can write the key at, beside its entry in the brand's file
const SERVER_ENTRY = "{ targets: { backend: { projectType: 'custom' } } }";
const PLACES = {
  'at the top of the brand\'s file': { lines: "projectType: 'custom'," },
  'in the target\'s own file': { files: { 'targets/backend/config/omega.json5': "{ projectType: 'custom' }" } },
  'in the company\'s file': { lines: "company: { id: 'fixture-co' },", company: SERVER_ENTRY },
  'in the brand\'s production file, asked for production': { files: { 'config/omega.production.json5': SERVER_ENTRY }, environment: 'production' },
};

describe('backend-custom-mode', () => {
  // ─── Discovery ───────────────────────────────────────────────────────────────
  test('discovery reads the project type off the brand config and marks the backend entry', () => {
    const custom = backendEntry(makeBrand({ projectType: 'custom' }));
    assert.strictEqual(custom.target, 'backend', 'a custom-MODE backend is still a framework target');
    assert.strictEqual(custom.custom, undefined, 'and never a custom TARGET');
    assert.strictEqual(custom.projectType, 'custom');

    assert.strictEqual(backendEntry(makeBrand({ projectType: 'firebase' })).projectType, 'firebase');
    assert.strictEqual(backendEntry(makeBrand()).projectType, 'firebase', 'unset is the Cloud Functions default');

    // The mode is a backend fact — nothing else carries it
    const web = discoverTargets(makeBrand({ projectType: 'custom' })).find((entry) => entry.target === 'web');
    assert.strictEqual(web.projectType, undefined);
  });

  for (const order of [['api', 'server'], ['server', 'api']]) {
    test(`with one backend of each kind, ${order[0]} declared first, each entry has its own`, () => {
      assert.deepStrictEqual(kindsOf(discoverTargets(twoKinds(order))), { api: 'firebase', server: 'custom' });
    });
  }

  for (const [where, { lines = '', files = {}, company, environment }] of Object.entries(PLACES)) {
    test(`projectType: 'custom' ${where} makes the backend a server to every reader of the brand`, () => {
      const root = writeTree({
        'config/omega.json5': `{ brand: { id: 'b', name: 'B' }, ${lines} targets: { backend: { type: 'backend' } } }`,
        'targets/backend/package.json': '{}',
        ...files,
      }, 'omega-backend-places-');
      const { env } = companyMachine(company);

      assert.deepStrictEqual(kindsOf(discoverTargets(root, { env, environment })), { backend: 'custom' });
      assert.deepStrictEqual(kindsOf(loadBrand(root, { env, environment }).targets), { backend: 'custom' });
    });
  }

  test('the target\'s own file wins over the brand\'s', () => {
    const root = makeBrand({ projectType: 'custom', files: { 'targets/backend/config/omega.json5': "{ projectType: 'firebase' }" } });

    assert.deepStrictEqual(kindsOf(discoverTargets(root)), { backend: 'firebase' });
  });

  test('a brand file that cannot be read stops no discovery: its backend reads as firebase', () => {
    const root = writeTree({
      'config/omega.json5': "{ brand: { id: 'b', ",
      'targets/backend/config/omega.json5': "{ targets: { backend: { type: 'backend' } } }",
    }, 'omega-backend-unread-');

    assert.deepStrictEqual(kindsOf(discoverTargets(root, { env: ownEnv({ OMEGA_HOME: mkTmp('omega-backend-home-') }) })), { backend: 'firebase' });
  });

  // ─── The verb lanes ──────────────────────────────────────────────────────────
  test('with one backend of each kind, build and test run each target\'s own script', () => {
    const root = twoKinds(['api', 'server'], {
      api: { build: 'omega build', test: 'omega test' },
      server: { build: 'node build.js', test: 'node --test' },
    });

    for (const verb of ['build', 'test']) {
      const runs = discoverTargets(root).map((entry) => [entry.name, resolveTargetRun(entry, verb, ['--filter=one']).args]);
      assert.deepStrictEqual(Object.fromEntries(runs), { api: ['run', verb, '--', '--filter=one'], server: ['run', verb] }, 'only omega\'s own script hears a flag');
    }
  });

  test('a custom-mode backend deploys and tests through its OWN scripts, bare', () => {
    const entry = backendEntry(makeBrand({ projectType: 'custom', scripts: { deploy: 'render deploys create', test: 'node --test' } }));

    for (const verb of ['deploy', 'test']) {
      const run = resolveTargetRun(entry, verb, ['--snapshot=abc']);
      assert.strictEqual(run.kind, 'framework', 'a custom-MODE backend is still a framework target');
      assert.strictEqual(run.command, 'npm');
      assert.deepStrictEqual(run.args, ['run', verb], 'the brand\'s own script hears no framework flags');
    }
  });

  test('a custom-mode backend with no such script steps aside loudly, naming the target and the verb', () => {
    const entry = backendEntry(makeBrand({ projectType: 'custom', scripts: { test: 'node --test' } }));

    const run = resolveTargetRun(entry, 'deploy', []);
    assert.strictEqual(run.kind, 'skip');
    assert.match(run.detail, /deploy/);
    assert.match(run.detail, /targets\/backend/);
  });

  test('a custom-mode backend stops at the PLAN on a dry run — its script cannot honor the flag', () => {
    const entry = backendEntry(makeBrand({ projectType: 'custom', scripts: { deploy: 'render deploys create' } }));

    const run = resolveTargetRun(entry, 'deploy', [], { dryRun: true });
    assert.strictEqual(run.kind, 'plan');
    assert.match(run.detail, /npm run deploy/);
  });

  test('a firebase-mode backend runs the same lane, and its own `omega deploy` takes the dry-run flag', () => {
    const entry = backendEntry(makeBrand({ scripts: { deploy: 'omega deploy' } }));

    const run = resolveTargetRun(entry, 'deploy', ['--dry-run'], { dryRun: true });
    assert.strictEqual(run.kind, 'framework');
    assert.strictEqual(run.framework, '@omega.js/backend');
    assert.deepStrictEqual(run.args, ['run', 'deploy', '--', '--dry-run'], 'the framework verb plans itself');
  });

  // ─── The dev leg ─────────────────────────────────────────────────────────────
  test('the dev leg for a custom-mode backend is its own start script, the one leg every target runs', () => {
    assert.deepStrictEqual(devCommand.DEV_LEG, ['npm', 'run', 'start']);
    assert.strictEqual(devCommand.devLegFor, undefined, 'no per-kind leg table: the mode decides what `start` runs, never the manager');
    assert.strictEqual(devCommand.DEV_LEGS, undefined);
  });

  // ─── The Firebase-only check ─────────────────────────────────────────────────
  test('the testing service stops demanding a firebase.json a custom backend has no reason to carry', (t) => {
    const lines = captureConsole(t);

    const recorder = { passed: [], failed: [], notes: [] };
    const record = {
      pass: (name) => recorder.passed.push(name),
      fail: (name, error) => recorder.failed.push({ name, error }),
      warn: () => {},
      note: (name, detail) => recorder.notes.push(`${name}: ${detail}`),
    };

    const root = makeBrand({ files: { 'targets/backend/config/omega.json5': "{ projectType: 'custom' }", 'targets/backend/dist/package.json': { name: 'staged' } } });
    checkTargetFiles(record, backendEntry(root));

    assert.deepStrictEqual(recorder.failed, [], 'a custom backend has no firebase.json and that is correct');
    assert.ok(recorder.passed.includes('backend: staged dist/'), 'the build output is still checked — a custom backend still stages');
    assert.ok(recorder.notes.some((note) => note.includes('firebase.json') && note.includes('custom')), `the skipped check must say WHY it did not run: ${JSON.stringify(recorder.notes)}`);
  });

  test('a firebase-mode backend still fails without its firebase.json', (t) => {
    const recorder = { passed: [], failed: [], notes: [] };
    const record = {
      pass: (name) => recorder.passed.push(name),
      fail: (name, error) => recorder.failed.push({ name, error }),
      warn: () => {},
      note: (name, detail) => recorder.notes.push(`${name}: ${detail}`),
    };
    const lines = captureConsole(t);

    checkTargetFiles(record, backendEntry(makeBrand()));

    assert.ok(recorder.failed.some((entry) => entry.name === 'backend: firebase.json'));
  });
});
