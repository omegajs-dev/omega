/**
 * Deploy staging: functions/ is GENERATED from the authored target tree (src
 * copy, derived manifest, composed brand⊕local config, and the target-root files
 * that ride the artifact). Exercised on real temp trees.
 *
 * The local-package PACK is `@omega.js/devkit/pack-local`, whose algorithm cases
 * live in `packages/devkit/test/commands/deploy/pack-local.test.js`. Here is the DEPLOY-level
 * contract: a staging failure exits the verb nonzero, naming the package it
 * could not stage, and a deploy of functions uploads the brand's own lock.
 * The last cases are a stage over an earlier one: what it writes, and what it leaves.
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const jetpack = require('fs-jetpack');

const { stageFunctions } = require('../../../dist/cli/utils/stage-functions.js');
const { loadConfig } = require('../../lib/_shared-config.js');
const { SERVICE_ACCOUNT, LOCKED_PEERS, cloudTools, targetDir, lockBrand, runDeploy } = require('../../lib/_deploy-lane.js');
const { peerDependencies } = require('../../../package.json');
const { NO_REGISTRY } = require('../../../dist/vendor/devkit/test/loopback-registry.js');
const { NO_RECORDED_TOOLS } = require('../../../dist/vendor/devkit/test/recorded-tools.js');
const assert = require('node:assert/strict');
const { describe, test, mkTmp } = require('@omega.js/backend/test');

const BACKEND_BIN = path.resolve(__dirname, '../../../bin/omega');

// An upload that keeps what it was handed: the deploy puts `dist/` back once it is done
const KEEPS_THE_UPLOAD = 'cp -R dist uploaded';

function makeTmp() {
  return mkTmp('backend-stage-');
}

// Stages a brand target that names Node 20 in its own package.json,
// its config entry carrying `entry`.
function stageNodeTarget(entry = {}) {
  const brandRoot = makeTmp();
  const targetRoot = path.join(brandRoot, 'targets', 'backend');
  jetpack.write(path.join(brandRoot, 'config', 'omega.json5'), JSON.stringify({
    brand: { id: 'acme', name: 'Acme Corp', url: 'https://acme.test' },
    targets: { backend: { type: 'backend', ...entry } },
  }));
  jetpack.write(path.join(targetRoot, 'package.json'), JSON.stringify({ name: 'acme-backend', private: true, engines: { node: '20' } }));
  jetpack.write(path.join(targetRoot, 'src', 'index.js'), 'module.exports = 1;\n');
  return stageFunctions({ projectDir: targetRoot });
}

const PAST = new Date('2020-01-01T00:00:00Z');

/** Every file below `dir`, as sorted paths from it; none where there is no folder. */
function filesIn(dir) {
  if (!jetpack.exists(dir)) return [];

  return fs.readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)))
    .sort();
}

/** The files below `dir` that were written since each was given PAST for its time. */
function writtenIn(dir) {
  return filesIn(dir).filter((file) => fs.statSync(path.join(dir, file)).mtimeMs !== PAST.getTime());
}

/** A target that is staged, with packages and a log in its dist/ and every file there from PAST. */
function stagedTarget() {
  const projectDir = makeTmp();
  jetpack.write(path.join(projectDir, 'config', 'omega.json5'), { brand: { id: 'acme', url: 'https://acme.test' }, targets: { backend: { type: 'backend' } } });
  jetpack.write(path.join(projectDir, 'package.json'), { name: 'acme-backend', private: true });
  jetpack.write(path.join(projectDir, '.env'), 'FAKE_KEY="value"\n');
  jetpack.write(path.join(projectDir, 'src', 'index.js'), 'module.exports = 1;\n');
  jetpack.write(path.join(projectDir, 'src', 'jobs', 'daily.js'), 'module.exports = 1;\n');

  const { distDir: dist } = stageFunctions({ projectDir });
  jetpack.write(path.join(dist, 'node_modules', 'marker.txt'), 'kept');
  jetpack.write(path.join(dist, 'emulator.log'), 'kept');
  for (const file of filesIn(dist)) fs.utimesSync(path.join(dist, file), PAST, PAST);

  return { projectDir, dist };
}

describe('Deploy staging: the functions upload is self-contained', () => {
  // The exit code IS the contract: a run that prints the ✗ must not read as
  // a success. Spawn the real bin; nothing else pins an exit code.
  test('deploy-exits-nonzero-when-staging-fails', { skip: NO_RECORDED_TOOLS }, async () => {
    const tmp = makeTmp();

    const targetRoot = path.join(tmp, 'app');
    jetpack.write(path.join(targetRoot, 'package.json'), JSON.stringify({
      name: 'exit-code-backend',
      version: '0.0.1',
      private: true,
      // The peers declared, so the verb's alignment step installs nothing here, and a local
      // dep whose directory carries no package.json, which the stage stops at ahead of its pack
      dependencies: { ...peerDependencies, '@omega.js/brokenpkg': 'file:../brokenpkg' },
    }, null, 2));
    jetpack.write(path.join(targetRoot, 'src', 'index.js'), 'module.exports = 1;\n');
    jetpack.write(path.join(targetRoot, 'config', 'omega.json5'), '{ brand: { id: \'exit-code\', name: \'Exit Code\' }, targets: { backend: { type: "backend" } } }');
    jetpack.write(path.join(targetRoot, 'firebase.json'), JSON.stringify({ functions: { source: 'dist' } }, null, 2));
    jetpack.write(path.join(targetRoot, 'service-account.json'), SERVICE_ACCOUNT);
    jetpack.dir(path.join(tmp, 'brokenpkg'));

    // `--direct` IS the staging lane: the bare verb dispatches CI.
    const run = spawnSync(process.execPath, [BACKEND_BIN, 'deploy', '--direct'], {
      cwd: targetRoot,
      encoding: 'utf8',
      env: { ...process.env, ...NO_REGISTRY, PATH: cloudTools().PATH, OMEGA_SKIP_FRESHNESS: '1' },
    });

    assert.notStrictEqual(run.status, 0, `a failed staging exits nonzero (got ${run.status})`);
    assert.match(run.stdout + run.stderr, /Local dependency @omega\.js\/brokenpkg has no package\.json/, 'the failure names the package it could not stage');

    jetpack.remove(tmp);
  });

  // The registry holds a newer release of each peer than the brand locked
  test('an-unlinked-brand-uploads-a-lock-with-the-versions-its-own-lock-names', { skip: NO_RECORDED_TOOLS }, async (t) => {
    const { root, dir } = targetDir({ brandRoot: true, project: true });
    await lockBrand(t, root);

    const run = await runDeploy(t, dir, { direct: true }, { upload: KEEPS_THE_UPLOAD });

    const lock = jetpack.read(path.join(dir, 'uploaded', 'package-lock.json'), 'json');
    assert.ok(lock, `the upload holds a lock\n${run.output}`);
    const uploaded = Object.keys(LOCKED_PEERS).map((name) => [name, lock.packages[`node_modules/${name}`]?.version]);
    assert.deepStrictEqual(Object.fromEntries(uploaded), LOCKED_PEERS);
  });

  test('a-deploy-of-hosting-alone-runs-no-npm-and-uploads-no-lock', { skip: NO_RECORDED_TOOLS }, async (t) => {
    const { root, dir } = targetDir({ brandRoot: true, project: true });
    await lockBrand(t, root);

    const run = await runDeploy(t, dir, { direct: true, only: 'hosting' }, { upload: KEEPS_THE_UPLOAD, tools: { npm: {} } });

    assert.strictEqual(jetpack.exists(path.join(dir, 'uploaded')), 'dir', run.output);
    assert.deepStrictEqual(run.shell.filter((command) => command.startsWith('npm')), []);
    assert.strictEqual(jetpack.exists(path.join(dir, 'uploaded', 'package-lock.json')), false);
  });

  test('stage-functions-carries-the-composed-config-across-the-upload-boundary', async () => {
    const tmp = makeTmp();

    // Brand monorepo shape under the src/dist pillar: authored target tree
    // (src/ + target-root manifest), NO local omega.json5: the brand file's
    // targets section is the per-target home, and the STAGE step must carry
    // the composed config across the upload boundary.
    const brandRoot = path.join(tmp, 'acme');
    const targetRoot = path.join(brandRoot, 'targets', 'backend');
    jetpack.write(path.join(brandRoot, 'config', 'omega.json5'), `{
          // brand layer — must cross the upload boundary
          brand: { id: 'acme', name: 'Acme Corp', url: 'https://acme.test' },
          targets: { backend: { type: 'backend', flavor: 'api' }, web: { type: 'web' } },
        }`);
    jetpack.write(path.join(targetRoot, 'package.json'), JSON.stringify({
      name: 'acme-backend',
      private: true,
      license: 'UNLICENSED',
      // The relative file: dep is spelled from the TARGET ROOT; the staged
      // manifest must respell it one level deeper (dist/)
      dependencies: { 'firebase-admin': '^13.0.0', '@acme/lib': 'file:../../libs/lib' },
    }, null, 2));
    jetpack.write(path.join(targetRoot, 'src', 'index.js'), 'module.exports = 1;\n');
    jetpack.write(path.join(targetRoot, 'src', 'routes', 'ping', 'get.js'), 'module.exports = 2;\n');
    jetpack.write(path.join(targetRoot, 'src', '.dotrc'), 'dotfiles ride the copy\n');
    jetpack.write(path.join(targetRoot, 'src', 'public', '404.html'), 'CONSUMER 404\n');
    jetpack.write(path.join(targetRoot, '.env'), 'FAKE_KEY="value"\n');
    // Runtime artifacts that must SURVIVE a re-stage
    jetpack.write(path.join(targetRoot, 'dist', 'node_modules', 'marker.txt'), 'kept');
    jetpack.write(path.join(targetRoot, 'dist', 'emulator.log'), 'kept');
    jetpack.write(path.join(targetRoot, 'dist', 'stale-old-file.js'), 'wiped');

    const { distDir } = stageFunctions({ projectDir: targetRoot });

    // src copied, derived manifest, stale content wiped, artifacts preserved
    assert.strictEqual(jetpack.read(path.join(distDir, 'index.js')), 'module.exports = 1;\n');
    assert.strictEqual(jetpack.read(path.join(distDir, 'routes', 'ping', 'get.js')), 'module.exports = 2;\n');
    assert.strictEqual(jetpack.read(path.join(distDir, '.dotrc')), 'dotfiles ride the copy\n', 'dotfiles in src/ are copied');
    assert.strictEqual(jetpack.exists(path.join(distDir, 'stale-old-file.js')), false, 'previous stage wiped');

    // public/: consumer override wins, template default fills the gap
    assert.strictEqual(jetpack.read(path.join(distDir, 'public', '404.html')), 'CONSUMER 404\n', 'src/public override wins');
    assert.ok(jetpack.exists(path.join(distDir, 'public', 'index.html')), 'template default fills the gap');
    assert.strictEqual(jetpack.exists(path.join(distDir, 'public', 'public')), false, 'src/public never double-nests');
    assert.strictEqual(jetpack.read(path.join(distDir, 'node_modules', 'marker.txt')), 'kept', 'node_modules preserved');
    assert.strictEqual(jetpack.read(path.join(distDir, 'emulator.log')), 'kept', 'logs preserved');
    assert.strictEqual(jetpack.read(path.join(distDir, '.env')), 'FAKE_KEY="value"\n', '.env rides the artifact');
    const manifest = jetpack.read(path.join(distDir, 'package.json'), 'json');
    assert.strictEqual(manifest.name, 'acme-backend-functions');
    assert.strictEqual(manifest.main, 'index.js');
    assert.strictEqual(manifest.engines.node, '24');
    // The target's license rides into the artifact, so the uploaded
    // package states the same thing the target does
    assert.strictEqual(manifest.license, 'UNLICENSED', "the target manifest's license carries into the staged one");
    assert.deepStrictEqual(manifest.dependencies, {
      'firebase-admin': '^13.0.0',
      '@acme/lib': 'file:../../../libs/lib', // target-root-relative → dist-relative
    });
    assert.strictEqual(manifest.scripts, undefined, 'scripts never ship in the artifact');

    // Simulate the upload: the staged folder ALONE, no brand parent;
    // the real loader must resolve brand values, not defaults
    assert.ok(jetpack.read(path.join(distDir, 'config', 'omega.json5')).startsWith('// Staged by `omega build`'), 'staged config carries the banner');
    const uploadDir = path.join(tmp, 'upload');
    jetpack.copy(distDir, uploadDir);
    const uploaded = loadConfig(uploadDir, 'backend', {
      defaults: { brand: { id: 'my-app', name: 'My Brand' } },
    });
    assert.strictEqual(uploaded.config.brand.name, 'Acme Corp', 'brand layer crossed the boundary');
    assert.strictEqual(uploaded.config.flavor, 'api', 'brand target section survived the flatten');
    assert.strictEqual(uploaded.enabled, true);

    // Re-stage after a brand edit: the staged config NEVER feeds back in
    // as a local layer (the wipe runs before the compose), so nothing goes stale
    jetpack.write(path.join(brandRoot, 'config', 'omega.json5'), `{
          brand: { id: 'acme', name: 'Acme Corp RENAMED', url: 'https://acme.test' },
          targets: { backend: { type: 'backend', flavor: 'api' }, web: { type: 'web' } },
        }`);
    stageFunctions({ projectDir: targetRoot });
    const restaged = loadConfig(distDir, 'backend');
    assert.strictEqual(restaged.config.brand.name, 'Acme Corp RENAMED', 'brand edit reflected on re-stage');

    jetpack.remove(tmp);
  });

  test('the-staged-engines-node-is-the-default-runtime-whatever-the-target-manifest-says', () => {
    const { distDir } = stageNodeTarget();

    assert.deepStrictEqual(jetpack.read(path.join(distDir, 'package.json'), 'json').engines, { node: '24' });
  });

  test('the-staged-engines-node-follows-node-runtime-in-config', () => {
    const { distDir } = stageNodeTarget({ node: { runtime: 26 } });

    assert.deepStrictEqual(jetpack.read(path.join(distDir, 'package.json'), 'json').engines, { node: '26' });
  });

  test('stage-functions-composes-the-artifact-for-ONE-environment', async () => {
    const tmp = makeTmp();
    const targetRoot = path.join(tmp, 'targets', 'backend');

    jetpack.write(path.join(tmp, 'config', 'omega.json5'), `{
          brand: { id: 'acme', name: 'Acme Corp', url: 'https://acme.test' },
          targets: { backend: { type: 'backend' } },
        }`);
    jetpack.write(path.join(targetRoot, 'package.json'), JSON.stringify({ name: 'acme-backend', private: true }));
    jetpack.write(path.join(targetRoot, 'src', 'index.js'), 'module.exports = 1;\n');

    // The base .env is the live account; `.env.development` overlays the
    // test credential a local run uses. dist/.env is COMPOSED from the
    // cascade by schema: keys only, no marker comments, never a verbatim copy.
    jetpack.write(path.join(targetRoot, '.env'), [
      'STRIPE_SECRET_KEY="sk_live_fixture"',
      'OMEGA_ADMIN_KEY="fixture-admin-key"',
      '',
    ].join('\n'));
    jetpack.write(path.join(targetRoot, '.env.development'), 'STRIPE_SECRET_KEY="sk_test_fixture"\n');

    // A LOCAL stage composes base + development: the emulator gets the
    // test credential and never touches the live account
    const local = stageFunctions({ projectDir: targetRoot, environment: 'development' });
    const localStaged = jetpack.read(path.join(local.distDir, '.env'));
    assert.strictEqual(/^STRIPE_SECRET_KEY="sk_test_fixture"$/m.test(localStaged), true, 'the development overlay wins locally');
    assert.strictEqual(/^OMEGA_ADMIN_KEY="fixture-admin-key"$/m.test(localStaged), true, 'keys no overlay touches come from the base');

    // The DEPLOY stage composes base + production. No `.env.production`
    // exists, so the base ships, and the development overlay's value never
    // rides the upload, neither as a row nor as a value
    const deploy = stageFunctions({ projectDir: targetRoot, environment: 'production' });
    const staged = jetpack.read(path.join(deploy.distDir, '.env'));

    assert.strictEqual(/^STRIPE_SECRET_KEY="sk_live_fixture"$/m.test(staged), true, 'the deployed artifact carries the live key');
    assert.strictEqual(staged.includes('sk_test_fixture'), false, "another environment's value never rides the upload");
    assert.strictEqual(/_DEV=/.test(staged), false, 'the _DEV twins are gone from the mechanism entirely');
    assert.strictEqual(/^OMEGA_ADMIN_KEY="fixture-admin-key"$/m.test(staged), true, 'unrelated keys are untouched');

    jetpack.remove(tmp);
  });

  test('stage-functions-requires-the-authored-tree', async () => {
    const tmp = makeTmp();

    // The message a call throws, or '' when it returns, for the regex checks below.
    const messageOf = (fn) => {
      try { fn(); return ''; } catch (e) { return e.message; }
    };

    // No package.json at the target root → the manifest moved (clear error)
    jetpack.write(path.join(tmp, 'src', 'index.js'), '// code');
    assert.ok(/manifest lives at the TARGET ROOT/.test(messageOf(() => stageFunctions({ projectDir: tmp }))), 'missing manifest names the target-root home');

    // Manifest but no src/ → instruct the src-first move
    jetpack.write(path.join(tmp, 'package.json'), JSON.stringify({ name: 'x', private: true }));
    jetpack.remove(path.join(tmp, 'src'));
    assert.ok(/backend targets are src-first/.test(messageOf(() => stageFunctions({ projectDir: tmp }))), 'missing src/ instructs the src-first move');

    jetpack.remove(tmp);
  });

  test('stage-functions-refuses-the-framework-package-itself', async () => {
    const tmp = makeTmp();

    // The framework package's own shape: a package.json named @omega.js/backend
    // beside a src/ dir, exactly what a target root looks like to the stage.
    // Staged, it would wipe the framework's OWN dist/ and leave the CLI
    // unbootable until `npm run prepare`.
    jetpack.write(path.join(tmp, 'package.json'), JSON.stringify({ name: '@omega.js/backend', private: true }));
    jetpack.write(path.join(tmp, 'src', 'index.js'), '// framework source');
    jetpack.write(path.join(tmp, 'dist', 'index.js'), '// prepared output');

    const messageOf = (fn) => {
      try { fn(); return ''; } catch (e) { return e.message; }
    };
    const message = messageOf(() => stageFunctions({ projectDir: tmp }));

    assert.ok(/@omega\.js\/backend framework package/.test(message), `refusal names the framework package: ${message}`);
    assert.ok(/npm run prepare/.test(message), 'refusal names how the framework dist/ is built');
    assert.strictEqual(jetpack.read(path.join(tmp, 'dist', 'index.js')), '// prepared output', 'refusal lands BEFORE the wipe: the prepared dist/ survives');

    jetpack.remove(tmp);
  });
});

// The emulator of another run may read dist/ while this one stages, and loads its functions again on each write.
describe('a stage over the one that is there writes what differs alone', () => {
  test('a-target-staged-again-as-it-was-has-no-file-written', () => {
    const { projectDir, dist } = stagedTarget();

    stageFunctions({ projectDir });

    assert.deepStrictEqual(writtenIn(dist), []);
  });

  test('a-changed-a-new-and-a-removed-source-file-are-written-alone-and-the-manifest-after-them', () => {
    const { projectDir, dist } = stagedTarget();
    jetpack.write(path.join(projectDir, 'src', 'index.js'), 'module.exports = 2;\n');
    jetpack.write(path.join(projectDir, 'src', 'routes', 'pong', 'get.js'), 'module.exports = 3;\n');
    jetpack.remove(path.join(projectDir, 'src', 'jobs', 'daily.js'));

    stageFunctions({ projectDir });

    const pong = path.join('routes', 'pong', 'get.js');
    const written = writtenIn(dist);
    assert.deepStrictEqual(written, ['index.js', 'package.json', pong]);
    assert.deepStrictEqual([jetpack.read(path.join(dist, 'index.js')), jetpack.read(path.join(dist, pong))], ['module.exports = 2;\n', 'module.exports = 3;\n']);
    assert.strictEqual(jetpack.exists(path.join(dist, 'jobs')), false, 'the removed one is gone, its empty folder too');
    // firebase-tools hears of a changed file alone, so the one that changes each time is the last
    const writtenAt = (file) => fs.statSync(path.join(dist, file), { bigint: true }).mtimeNs;
    assert.deepStrictEqual(written.filter((file) => writtenAt(file) > writtenAt('package.json')), []);
    assert.deepStrictEqual(filesIn(path.join(projectDir, '.temp')), [], 'no copy of the .env is left behind');
  });

  test('a-stage-that-throws-leaves-dist-as-it-was-and-nothing-of-its-own', () => {
    const { projectDir, dist } = stagedTarget();
    const before = filesIn(dist);
    jetpack.write(path.join(projectDir, 'src', 'index.js'), 'module.exports = 2;\n');
    // A rules file with no rules in it, which the stage reads near its end
    jetpack.write(path.join(projectDir, 'firestore.rules'), 'service cloud.firestore {}\n');

    assert.throws(() => stageFunctions({ projectDir }), /firestore\.rules/);

    assert.deepStrictEqual([filesIn(dist), writtenIn(dist)], [before, []], 'the same files, none of them written');
    assert.deepStrictEqual(filesIn(path.join(projectDir, '.temp')), []);
  });
});
