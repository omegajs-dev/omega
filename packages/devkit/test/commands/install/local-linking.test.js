// Unit tests for src/local.js, local-development linking.
//
// Real-execution only (no mocks): monorepo resolution runs against THIS repo, and
// real `npm install` runs where npm's own resolution IS the behavior (the
// tree-wide link, and the brand lockfile inside an outer workspace). Offline by
// construction: file: specs, and a registry stub on an ephemeral 127.0.0.1 port.
// Every npm runs on npmEnv's PATH, which holds no npu and no Socket Firewall.

const { describe, test, mkTmp, writeLinkedTree, start, ownEnv } = require('@omega.js/devkit/test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const jetpack = require('fs-jetpack');
const { spawnSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { startRegistry, npmEnv } = require('@omega.js/devkit/test/loopback-registry');
const { recordTools, NO_RECORDED_TOOLS, OWN_NPM } = require('@omega.js/devkit/test/recorded-tools');
const local = require('../../../src/local');
const { assertBrandLockfile } = require('../../../src/brand-version');
const { regenerateLockfile } = require('../../../src/lockfile');
const { day, agedPackage, youngReleases, WAITS_BUT_OWN, noExcludeList } = require('../../lib/_aged-package.js');

const MONOREPO_ROOT = fs.realpathSync(path.resolve(__dirname, '..', '..', '..', '..', '..'));
const FIXTURES = path.join(__dirname, '..', '..', 'fixtures', 'local');
const FAKE_MONOREPO = path.join(FIXTURES, 'fake-monorepo');
const NO_EXCLUDE_LIST = noExcludeList();

/**
 * Stage a brand root whose one target declares @omega.js/web, beside a
 * monorepo-shaped checkout. `link` decides how the dependency resolves:
 * 'registry' installs a real directory under node_modules, 'monorepo' symlinks
 * it to the checkout's packages/web.
 * @param {string} link - 'registry' | 'monorepo'
 * @returns {{ scratch: string, brandRoot: string, monorepoRoot: string }}
 */
function stageLinkedBrand(link) {
  const scratch = mkTmp('omega-linked-brand-');
  const monorepoRoot = path.join(scratch, 'omega');
  const brandRoot = path.join(scratch, 'brand');
  const target = path.join(brandRoot, 'targets', 'web');
  const installed = path.join(brandRoot, 'node_modules', '@omega.js', 'web');

  fs.mkdirSync(path.join(monorepoRoot, 'packages', 'devkit'), { recursive: true });
  fs.mkdirSync(path.join(monorepoRoot, 'packages', 'web'), { recursive: true });
  fs.writeFileSync(path.join(monorepoRoot, 'package.json'), JSON.stringify({ name: 'omega', private: true }));
  fs.writeFileSync(path.join(monorepoRoot, 'packages', 'devkit', 'package.json'), JSON.stringify({ name: '@omega.js/devkit' }));
  fs.writeFileSync(path.join(monorepoRoot, 'packages', 'web', 'package.json'), JSON.stringify({ name: '@omega.js/web' }));

  fs.mkdirSync(target, { recursive: true });
  fs.writeFileSync(path.join(brandRoot, 'package.json'), JSON.stringify({ name: 'fixture-brand', private: true }));
  fs.writeFileSync(path.join(target, 'package.json'), JSON.stringify({ name: 'fixture-site', dependencies: { '@omega.js/web': '*' } }));

  fs.mkdirSync(path.dirname(installed), { recursive: true });
  if (link === 'monorepo') {
    fs.symlinkSync(path.join(monorepoRoot, 'packages', 'web'), installed, 'dir');
  } else {
    fs.mkdirSync(installed, { recursive: true });
    fs.writeFileSync(path.join(installed, 'package.json'), JSON.stringify({ name: '@omega.js/web', version: '1.0.0' }));
  }

  return { scratch, brandRoot, monorepoRoot };
}

// ---- Vendor propagation

// The timeout a propagation pass has to start or finish.
const PASS_TIMEOUT = 5000;

/** Scratch packages/ tree with a devkit-like src dir. */
function vendorScratch({ withSrc = true } = {}) {
  const scratch = mkTmp('omega-vendor-prop-');
  const packagesDir = path.join(scratch, 'packages');
  // withSrc: false → no real fs watcher installs, so poke()-driven tests
  // exercise the pass machinery alone (macOS FSEvents can replay the recent
  // mkdir as a spurious event under load — a real watcher on the scratch dir
  // makes poke-based assertions racy)
  fs.mkdirSync(withSrc ? path.join(packagesDir, 'devkit', 'src') : packagesDir, { recursive: true });
  return { packagesDir };
}

// ---- Both flips regenerate the brand's OWN lockfile

/**
 * A brand nested inside an OUTER workspace root (the in-monorepo shape: the
 * omega monorepo lists `brands/*` as its workspaces), with one target.
 * A plain `npm install` in the brand climbs to the outer root and writes THAT
 * lockfile, which is the bug the flips have to answer for.
 *
 * @param {object} dependencies - target-a's dependencies.
 * @returns {{ scratch: string, outer: string, brand: string, targetA: string }}
 */
function makeNestedBrand(dependencies) {
  const scratch = mkTmp('omega-nested-brand-');
  const outer = path.join(scratch, 'outer');
  const brand = path.join(outer, 'brand');
  const targetA = path.join(brand, 'targets', 'target-a');
  fs.mkdirSync(targetA, { recursive: true });
  fs.writeFileSync(path.join(outer, 'package.json'), JSON.stringify({ name: 'outer', private: true, workspaces: ['brand'] }));
  fs.writeFileSync(path.join(brand, 'package.json'), JSON.stringify({ name: 'nested-brand', private: true, workspaces: ['targets/*'] }));
  fs.writeFileSync(path.join(targetA, 'package.json'), JSON.stringify({ name: 'nested-target-a', private: true, dependencies }));
  return { scratch, outer, brand, targetA };
}

/**
 * The loopback registry holding `@omega.js/client@0.1.0` and any package a case
 * adds, up while `fn` runs. The `env` it hands `fn` points npm at it, on a cache
 * and a user file of its own.
 *
 * @param {function} fn - async ({ url, requests, env }) => void
 * @param {object} [extra] - More packages, as `agedPackage` answers one, by name.
 * @param {string} [npmrc] - What the user file holds; none sets nothing.
 */
async function withRegistry(fn, extra = {}, npmrc) {
  const registry = await startRegistry({ '@omega.js/client': agedPackage('@omega.js/client', { '0.1.0': 60 }), ...extra });
  try {
    await fn({ url: registry.url, requests: registry.requests, env: npmEnv(registry, npmrc) });
  } finally {
    await registry.close();
  }
}

// ---- A lock omega writes, and the wait of the person's own npm

/**
 * A brand of its own, under no outer workspace, so npm installs into it.
 * @param {{ outer: string }} nested - What makeNestedBrand or makeLinkedBrand answered.
 * @returns {object} The same brand.
 */
function standalone(nested) {
  fs.rmSync(path.join(nested.outer, 'package.json'));
  return nested;
}

/** The versions of `names` a lock holds: the brand's own, or npm's record of the copies it installed. */
const versionsIn = (file, names) => {
  const { packages } = JSON.parse(fs.readFileSync(file, 'utf8'));
  return Object.fromEntries(names.map((name) => [name, packages[`node_modules/${name}`].version]));
};
const lockedVersions = (brand, ...names) => versionsIn(path.join(brand, 'package-lock.json'), names);
const installedVersions = (brand, ...names) => versionsIn(path.join(brand, 'node_modules', '.package-lock.json'), names);

/** Write a brand's lock with npm itself, omega's code nowhere in it. */
async function lockWithNpm(brand, env, ...flags) {
  // Awaited, never a sync run: the registry npm reads is in this process
  const npm = start('npm', ['install', '--package-lock-only', ...flags], { cwd: brand, env });
  assert.strictEqual((await npm.done).status, 0, npm.output());
}

/** An environment whose registry runs `save` when npm asks it for a package, and fails npm with its answer. */
async function failingRegistry(t, save) {
  const registry = http.createServer((request, response) => {
    save();
    response.writeHead(404).end();
  });
  t.after(() => registry.close());
  registry.listen(0, '127.0.0.1');
  await once(registry, 'listening');
  return { ...npmEnv(), npm_config_registry: `http://127.0.0.1:${registry.address().port}/` };
}

/** The lock the local era left behind: @omega.js/client a LINK into a checkout. */
function writeStaleLinkLock(brand, linkTarget) {
  fs.writeFileSync(path.join(brand, 'package-lock.json'), JSON.stringify({
    name: 'nested-brand',
    lockfileVersion: 3,
    requires: true,
    packages: {
      '': { name: 'nested-brand', workspaces: ['targets/*'] },
      [linkTarget]: { name: '@omega.js/client', version: '0.1.0' },
      'node_modules/@omega.js/client': { resolved: linkTarget, link: true },
      'node_modules/nested-target-a': { resolved: 'targets/target-a', link: true },
      'targets/target-a': { name: 'nested-target-a', dependencies: { '@omega.js/client': `file:../../${linkTarget}` } },
    },
  }, null, 2));
}

/**
 * A nested brand still on its local-era link: target-a's `file:` spec points at
 * a linked copy that sits at the SAME version the flip writes, under a stale
 * link lock. npm alone would accept the old link as satisfying `0.1.0` and keep
 * it.
 *
 * @param {object} [dependencies] - More of target-a's dependencies.
 * @returns {{ scratch: string, outer: string, brand: string, targetA: string, linked: string }}
 */
function makeLinkedBrand(dependencies = {}) {
  const { scratch, outer, brand, targetA } = makeNestedBrand({});
  const linked = path.join(scratch, 'linked-client');
  fs.mkdirSync(linked, { recursive: true });
  fs.writeFileSync(path.join(linked, 'package.json'), JSON.stringify({ name: '@omega.js/client', version: '0.1.0' }));
  fs.writeFileSync(path.join(targetA, 'package.json'), JSON.stringify({
    name: 'nested-target-a', private: true, dependencies: { '@omega.js/client': 'file:../../../../linked-client', ...dependencies },
  }));
  writeStaleLinkLock(brand, '../../linked-client');
  return { scratch, outer, brand, targetA, linked };
}

/** The two flips of a brand's specs, each with a brand that it flips and the `dep`s its target has beside. */
const FLIPS = [
  {
    verb: 'omega i local',
    brandOf: (dependencies) => standalone(makeNestedBrand({ '@omega.js/client': '*', ...dependencies })),
    flip: (options) => local.linkLocalPackages({ monorepoRoot: FAKE_MONOREPO, ...options }),
  },
  {
    verb: 'omega i live',
    brandOf: (dependencies) => standalone(makeLinkedBrand(dependencies)),
    flip: (options) => local.restoreRegistrySpecs(options),
  },
];

/** The text of each manifest a brand has, and of its lock, by its path; none for a file that is not there. */
function brandFiles(brand) {
  const files = ['package.json', ...fs.readdirSync(path.join(brand, 'targets')).map((name) => `targets/${name}/package.json`), 'package-lock.json'];
  return Object.fromEntries(files.filter((file) => fs.existsSync(path.join(brand, file))).map((file) => [file, fs.readFileSync(path.join(brand, file), 'utf8')]));
}

describe('local', () => {
  // ---- isMonorepoRoot / resolveMonorepoRoot
  test('isMonorepoRoot accepts the real monorepo and the fixture fake', () => {
    assert.strictEqual(local.isMonorepoRoot(MONOREPO_ROOT), true);
    assert.strictEqual(local.isMonorepoRoot(FAKE_MONOREPO), true);
  });

  test('isMonorepoRoot rejects a plain package and a missing dir', () => {
    assert.strictEqual(local.isMonorepoRoot(path.join(FIXTURES, 'brand')), false);
    assert.strictEqual(local.isMonorepoRoot(path.join(FIXTURES, 'nope')), false);
  });

  test('resolveMonorepoRoot self-locates the repo these tests run inside', () => {
    assert.strictEqual(local.resolveMonorepoRoot({ env: ownEnv(['OMEGA_MONOREPO']) }), MONOREPO_ROOT);
  });

  test('resolveMonorepoRoot honors OMEGA_MONOREPO override', () => {
    assert.strictEqual(local.resolveMonorepoRoot({ env: ownEnv({ OMEGA_MONOREPO: FAKE_MONOREPO }) }), path.resolve(FAKE_MONOREPO));
  });

  test('resolveMonorepoRoot throws on an invalid OMEGA_MONOREPO', () => {
    const env = ownEnv({ OMEGA_MONOREPO: path.join(FIXTURES, 'brand') });
    assert.throws(() => local.resolveMonorepoRoot({ env }), { message: /OMEGA_MONOREPO/ });
  });

  // ---- packageDir
  test('packageDir maps a scoped name to its packages/ directory', () => {
    assert.strictEqual(local.packageDir('/repo', '@omega.js/client'), path.join('/repo', 'packages', 'client'));
  });

  // ---- findInstallRoot / discoverTargets
  test('findInstallRoot answers the brand root from a target, its functions/, a deep folder and the root', () => {
    const brand = path.join(FIXTURES, 'brand');
    assert.strictEqual(local.findInstallRoot(path.join(brand, 'targets', 'site')), brand);
    assert.strictEqual(local.findInstallRoot(path.join(brand, 'targets', 'backend-api', 'functions')), brand);
    assert.strictEqual(local.findInstallRoot(path.join(brand, 'targets', 'site', 'src', 'assets', 'js')), brand);
    assert.strictEqual(local.findInstallRoot(brand), brand);
  });

  test('findInstallRoot treats a standalone project as its own root, never the Omega monorepo', () => {
    const standalone = path.join(FIXTURES, 'standalone-project');
    // The fixture lives INSIDE the Omega monorepo (which has brands/): the walk
    // must stop at the project, not classify the monorepo as a brand.
    assert.strictEqual(local.findInstallRoot(standalone), standalone);
  });

  test('findInstallRoot from inside a monorepo framework package answers that package, never the monorepo root', () => {
    const web = path.join(MONOREPO_ROOT, 'packages', 'web');
    assert.strictEqual(local.findInstallRoot(path.join(web, 'src', 'commands')), web);
  });

  test('findInstallRoot never answers a monorepo root that holds a targets/ folder', () => {
    const root = mkTmp('omega-install-root-');
    const web = path.join(root, 'packages', 'web');
    fs.mkdirSync(path.join(web, 'src'), { recursive: true });
    fs.mkdirSync(path.join(root, 'packages', 'devkit'), { recursive: true });
    fs.mkdirSync(path.join(root, 'targets', 'x'), { recursive: true });
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'omega', private: true }));
    fs.writeFileSync(path.join(root, 'packages', 'devkit', 'package.json'), JSON.stringify({ name: '@omega.js/devkit' }));
    fs.writeFileSync(path.join(web, 'package.json'), JSON.stringify({ name: '@omega.js/web' }));
    fs.writeFileSync(path.join(root, 'targets', 'x', 'package.json'), JSON.stringify({ name: 'x' }));
    assert.strictEqual(local.findInstallRoot(path.join(web, 'src')), web);
  });

  test('the ./local entry exports findInstallRoot and no second findBrandRoot', () => {
    const entry = require('@omega.js/devkit/local');
    assert.strictEqual(typeof entry.findInstallRoot, 'function');
    // config's findBrandRoot is the one function of that name.
    assert.strictEqual(entry.findBrandRoot, undefined);
  });

  test('discoverTargets lists the brand root plus every target with a package.json', () => {
    const brand = path.join(FIXTURES, 'brand');
    assert.deepStrictEqual(local.discoverTargets(brand), [
      brand,
      path.join(brand, 'targets', 'backend-api'),
      path.join(brand, 'targets', 'site'),
    ]);
  });

  test('discoverTargets on a standalone project returns just that project', () => {
    const standalone = path.join(FIXTURES, 'standalone-project');
    assert.deepStrictEqual(local.discoverTargets(standalone), [standalone]);
  });

  // ---- frameworkPackagesOf
  test('frameworkPackagesOf finds deps and devDeps with placement flags', () => {
    const site = path.join(FIXTURES, 'brand', 'targets', 'site');
    assert.deepStrictEqual(local.frameworkPackagesOf(site), [
      { name: '@omega.js/client', spec: '^5.0.0', dev: false, dir: site },
      { name: '@omega.js/web', spec: '^0.2.0', dev: true, dir: site },
    ]);
  });

  test('frameworkPackagesOf reads the target-root manifest (src/dist pillar — no functions/ probe)', () => {
    const backendTarget = path.join(FIXTURES, 'brand', 'targets', 'backend-api');
    assert.deepStrictEqual(local.frameworkPackagesOf(backendTarget), [
      { name: '@omega.js/backend', spec: '^6.0.0', dev: false, dir: backendTarget },
    ]);
  });

  test('frameworkPackagesOf is empty for a package with no @omega.js deps', () => {
    assert.deepStrictEqual(local.frameworkPackagesOf(path.join(FIXTURES, 'brand')), []);
  });

  // ---- linkLocalPackages (dryRun + real-symlink skip detection)
  test('linkLocalPackages plans the WHOLE brand tree: sibling targets included', async () => {
    const site = path.join(FIXTURES, 'brand', 'targets', 'site');
    const actions = await local.linkLocalPackages({ dir: site, monorepoRoot: FAKE_MONOREPO, dryRun: true });
    assert.deepStrictEqual(actions.map(({ name, action }) => ({ name, action })), [
        { name: '@omega.js/backend', action: 'missing' }, // sibling target scanned too — npm resolves the whole workspace tree
        { name: '@omega.js/client', action: 'link' },     // fake monorepo has packages/client
        { name: '@omega.js/web', action: 'missing' },     // ...but no packages/web
      ]);
  });

  test('linkLocalPackages skips deps already resolving to the monorepo copy under its file: spec', async () => {
    const scratch = writeLinkedTree({}, 'omega-link-test-', { '@omega.js/client': path.join(FAKE_MONOREPO, 'packages', 'client') });
    // The spec is relative to the folder, so the manifest follows it.
    const clientSpec = `file:${path.relative(scratch, fs.realpathSync(path.join(FAKE_MONOREPO, 'packages', 'client'))).split(path.sep).join('/')}`;
    fs.writeFileSync(path.join(scratch, 'package.json'), JSON.stringify({
      name: 'scratch-target',
      dependencies: { '@omega.js/client': clientSpec },
    }));

    const actions = await local.linkLocalPackages({ dir: scratch, monorepoRoot: FAKE_MONOREPO, dryRun: true });
    assert.deepStrictEqual(actions.map(({ name, action }) => ({ name, action })), [
      { name: '@omega.js/client', action: 'skip' },
    ]);
  });

  test('linkLocalPackages flips a registry pin even when a parent node_modules already resolves local', async () => {
    // An in-repo brand resolves every @omega.js package through the monorepo
    // root's workspace links, so the tree alone must never excuse a registry pin.
    const scratch = mkTmp('omega-link-pin-');
    const webPackage = path.join(scratch, 'packages', 'web');
    fs.mkdirSync(webPackage, { recursive: true });
    fs.writeFileSync(path.join(webPackage, 'package.json'), JSON.stringify({ name: '@omega.js/web', version: '0.51.0' }));
    fs.mkdirSync(path.join(scratch, 'node_modules', '@omega.js'), { recursive: true });
    fs.symlinkSync(webPackage, path.join(scratch, 'node_modules', '@omega.js', 'web'));

    const brand = path.join(scratch, 'brands', 'x');
    const webTarget = path.join(brand, 'targets', 'web');
    fs.mkdirSync(webTarget, { recursive: true });
    fs.writeFileSync(path.join(brand, 'package.json'), JSON.stringify({
      name: 'x', private: true, workspaces: ['targets/*'],
    }));
    fs.writeFileSync(path.join(webTarget, 'package.json'), JSON.stringify({
      name: 'x-web', private: true, dependencies: { '@omega.js/web': '0.51.0' },
    }));

    const actions = await local.linkLocalPackages({ dir: webTarget, monorepoRoot: scratch, dryRun: true });
    assert.deepStrictEqual(actions.map(({ name, action }) => ({ name, action })), [
      { name: '@omega.js/web', action: 'link' },
    ]);
  });

  test('linkLocalPackages links a fresh outside brand with ONE real install, so unpublished sibling specs cannot 404', async () => {
    // Two targets whose @omega.js deps exist ONLY in the fake monorepo: a per-dep
    // `npm install <path>` of target-a would die on target-b's registry-unresolvable
    // spec. The tree-wide flip must link both offline.
    const scratch = mkTmp('omega-link-brand-');
    fs.writeFileSync(path.join(scratch, 'package.json'), JSON.stringify({
      name: 'scratch-brand', private: true, workspaces: ['targets/*'],
    }));
    const targetA = path.join(scratch, 'targets', 'target-a');
    const targetB = path.join(scratch, 'targets', 'target-b');
    fs.mkdirSync(targetA, { recursive: true });
    fs.mkdirSync(targetB, { recursive: true });
    fs.writeFileSync(path.join(targetA, 'package.json'), JSON.stringify({
      name: 'scratch-target-a', private: true, dependencies: { '@omega.js/client': '*' },
    }));
    fs.writeFileSync(path.join(targetB, 'package.json'), JSON.stringify({
      name: 'scratch-target-b', private: true, devDependencies: { '@omega.js/devkit': '*' },
    }));

    // Every spec is a folder, so npm asks no registry
    const env = npmEnv();
    const actions = await local.linkLocalPackages({ dir: targetA, monorepoRoot: FAKE_MONOREPO, env });
    assert.deepStrictEqual(actions.map(({ name, action }) => ({ name, action })), [
      { name: '@omega.js/client', action: 'link' },
      { name: '@omega.js/devkit', action: 'link' },
    ]);

    // Specs flipped in place, placement preserved
    const pkgA = JSON.parse(fs.readFileSync(path.join(targetA, 'package.json'), 'utf8'));
    const pkgB = JSON.parse(fs.readFileSync(path.join(targetB, 'package.json'), 'utf8'));
    assert.match(pkgA.dependencies['@omega.js/client'], /^file:/, 'app-a dep flipped to file:');
    assert.match(pkgB.devDependencies['@omega.js/devkit'], /^file:/, 'app-b devDep flipped to file: in place');

    // The one real install materialized links for BOTH targets (hoisted)
    assert.strictEqual(fs.realpathSync(path.join(scratch, 'node_modules', '@omega.js', 'client')), fs.realpathSync(path.join(FAKE_MONOREPO, 'packages', 'client')), 'client resolves to the monorepo copy');
    assert.strictEqual(fs.realpathSync(path.join(scratch, 'node_modules', '@omega.js', 'devkit')), fs.realpathSync(path.join(FAKE_MONOREPO, 'packages', 'devkit')), 'sibling devkit resolves to the monorepo copy');

    // Rerun converges: everything skips, no manifest churn
    const before = fs.readFileSync(path.join(targetA, 'package.json'), 'utf8');
    const again = await local.linkLocalPackages({ dir: targetA, monorepoRoot: FAKE_MONOREPO, env });
    assert.deepStrictEqual(again.map(({ action }) => action), ['skip', 'skip'], 'second run all-skip');
    assert.strictEqual(fs.readFileSync(path.join(targetA, 'package.json'), 'utf8'), before, 'no rewrite on rerun');
  });

  // ---- Watch lock
  test('acquireWatchLock takes, holds, and releases the single-instance lock', () => {
    const scratch = mkTmp('omega-lock-test-');
    const first = local.acquireWatchLock(scratch);
    assert.deepStrictEqual(first, { acquired: true, pid: process.pid });
    assert.strictEqual(fs.existsSync(path.join(scratch, local.WATCH_LOCK)), true);

    // Second take fails while the (live) owner holds it
    const second = local.acquireWatchLock(scratch);
    assert.deepStrictEqual(second, { acquired: false, pid: process.pid });

    local.releaseWatchLock(scratch);
    assert.strictEqual(fs.existsSync(path.join(scratch, local.WATCH_LOCK)), false);
  });

  test('a stale lock (dead pid) is cleared and re-acquirable', () => {
    const scratch = mkTmp('omega-lock-test-');
    // A real pid that is guaranteed dead: a child that has already exited
    const dead = spawnSync(process.execPath, ['-e', '']);
    const lockPath = path.join(scratch, local.WATCH_LOCK);
    jetpack.write(lockPath, JSON.stringify({ pid: dead.pid }));

    assert.strictEqual(local.readLiveWatchPid(scratch), null);
    assert.strictEqual(fs.existsSync(lockPath), false); // stale lock swept
    assert.strictEqual(local.acquireWatchLock(scratch).acquired, true);
    local.releaseWatchLock(scratch);
  });

  test('resolveLinkedMonorepo names the checkout a brand resolves INTO', () => {
    const { brandRoot, monorepoRoot } = stageLinkedBrand('monorepo');
    assert.strictEqual(local.resolveLinkedMonorepo(brandRoot), monorepoRoot);
  });

  test('a registry-installed brand resolves into no monorepo at all', () => {
    const { brandRoot } = stageLinkedBrand('registry');
    assert.strictEqual(local.resolveLinkedMonorepo(brandRoot), null);
  });

  test('startMonorepoWatch declines to double-start when the lock is held', async () => {
    const scratch = mkTmp('omega-lock-test-');
    local.acquireWatchLock(scratch); // held by us, a live process
    const { ready, ...result } = local.startMonorepoWatch({ monorepoRoot: scratch });
    assert.deepStrictEqual(result, { alreadyRunning: true, pid: process.pid, child: null });
    await ready; // no initial prepare of our own to wait for
    local.releaseWatchLock(scratch);
  });

  // The pass/debounce/coalesce logic is tested through poke() — the documented
  // seam the real fs watchers feed (macOS FSEvents streams activate
  // asynchronously, so a write landing right after fs.watch() can be lost;
  // the one integration test below covers the fs layer flake-free).
  test('startVendorPropagation watches only packages with an existing src/', () => {
    const { packagesDir } = vendorScratch();
    const propagation = local.startVendorPropagation({
      packagesDir,
      packages: ['devkit', 'config', 'account'], // only devkit/src exists in the scratch
      dependents: [],
    });
    try {
      assert.deepStrictEqual(propagation.watched, ['devkit']);
    } finally {
      propagation.close();
    }
  });

  test('a change re-prepares every dependent, in order', async (t) => {
    const { packagesDir } = vendorScratch({ withSrc: false });
    const calls = [];
    const propagation = local.startVendorPropagation({
      packagesDir,
      packages: ['devkit'],
      dependents: [{ name: 'backend', dir: '/x' }, { name: 'client', dir: '/y' }],
      runPrepare: async (dependent) => { calls.push(dependent.name); },
      debounceMs: 25,
    });
    try {
      propagation.poke('devkit');
      await t.waitFor(() => assert.ok(calls.length >= 2, 'the pass to cover both dependents'), { timeout: PASS_TIMEOUT });
      await delay(150); // settle: a single change must not schedule another pass
      assert.deepStrictEqual(calls, ['backend', 'client']);
    } finally {
      propagation.close();
    }
  });

  test('rapid changes inside the debounce window coalesce into one pass', async (t) => {
    const { packagesDir } = vendorScratch({ withSrc: false });
    const calls = [];
    const propagation = local.startVendorPropagation({
      packagesDir,
      packages: ['devkit'],
      dependents: [{ name: 'backend', dir: '/x' }],
      runPrepare: async (dependent) => { calls.push(dependent.name); },
      debounceMs: 50,
    });
    try {
      propagation.poke('devkit');
      propagation.poke('devkit');
      propagation.poke('devkit');
      await t.waitFor(() => assert.ok(calls.length >= 1, 'the coalesced pass'), { timeout: PASS_TIMEOUT });
      await delay(200); // settle: the burst must not schedule further passes
      assert.deepStrictEqual(calls, ['backend']);
    } finally {
      propagation.close();
    }
  });

  test('a change landing mid-pass queues exactly one follow-up pass', async (t) => {
    const { packagesDir } = vendorScratch({ withSrc: false });
    const calls = [];
    const resolvers = [];
    const propagation = local.startVendorPropagation({
      packagesDir,
      packages: ['devkit'],
      dependents: [{ name: 'backend', dir: '/x' }],
      runPrepare: (dependent) => new Promise((resolve) => {
        calls.push(dependent.name);
        resolvers.push(resolve);
      }),
      debounceMs: 25,
    });
    try {
      propagation.poke('devkit');
      await t.waitFor(() => assert.ok(calls.length === 1, 'the first pass to start'), { timeout: PASS_TIMEOUT });

      // Two more changes while the first pass is still blocked in runPrepare —
      // they must fold into ONE follow-up, not one pass per change
      propagation.poke('devkit');
      propagation.poke('devkit');
      await delay(100); // let their debounce fire and mark the run pending
      resolvers.shift()();

      await t.waitFor(() => assert.ok(calls.length === 2, 'the follow-up pass'), { timeout: PASS_TIMEOUT });
      resolvers.shift()();
      await delay(200); // settle: no third pass
      assert.strictEqual(calls.length, 2);
    } finally {
      propagation.close();
    }
  });

  test('a failing prepare is contained: the rest of the pass still runs', async (t) => {
    const { packagesDir } = vendorScratch({ withSrc: false });
    const calls = [];
    const logs = [];
    const propagation = local.startVendorPropagation({
      packagesDir,
      packages: ['devkit'],
      dependents: [{ name: 'backend', dir: '/x' }, { name: 'client', dir: '/y' }],
      runPrepare: async (dependent) => {
        calls.push(dependent.name);
        if (dependent.name === 'backend') {
          throw new Error('boom');
        }
      },
      log: (line) => logs.push(line),
      debounceMs: 25,
    });
    try {
      propagation.poke('devkit');
      await t.waitFor(() => assert.ok(calls.length >= 2, 'the pass to reach the second dependent'), { timeout: PASS_TIMEOUT });
      assert.deepStrictEqual(calls, ['backend', 'client']);
      assert.ok(logs.some((line) => line.includes('backend') && line.includes('boom')), 'failure surfaced in the log');
    } finally {
      propagation.close();
    }
  });

  test('close() stops the watch: later changes trigger nothing', async () => {
    const { packagesDir } = vendorScratch({ withSrc: false });
    const calls = [];
    const propagation = local.startVendorPropagation({
      packagesDir,
      packages: ['devkit'],
      dependents: [{ name: 'backend', dir: '/x' }],
      runPrepare: async (dependent) => { calls.push(dependent.name); },
      debounceMs: 25,
    });
    propagation.close();
    propagation.poke('devkit');
    await delay(150);
    assert.deepStrictEqual(calls, []);
  });

  test('the real fs watch feeds the same pipeline (recursive, by package name)', async (t) => {
    const { packagesDir } = vendorScratch();
    const calls = [];
    const propagation = local.startVendorPropagation({
      packagesDir,
      packages: ['devkit'],
      dependents: [{ name: 'backend', dir: '/x' }, { name: 'client', dir: '/y' }],
      runPrepare: async (dependent) => { calls.push(dependent.name); },
      debounceMs: 25,
    });
    try {
      // A nested dir proves recursive: true carries. FSEvents activates
      // asynchronously, so keep editing until the pipeline reacts instead of
      // trusting the first write to be seen.
      const deepDir = path.join(packagesDir, 'devkit', 'src', 'nested');
      fs.mkdirSync(deepDir, { recursive: true });
      const target = path.join(deepDir, 'deep.js');
      const start = Date.now();
      let version = 0;
      while (calls.length === 0) {
        if (Date.now() - start > 10000) {
          throw new Error('fs.watch never delivered an event');
        }
        fs.writeFileSync(target, `// v${version += 1}\n`);
        await delay(200);
      }

      // Late events may run extra passes, so assert structure, not pass count:
      // every completed pass covers both dependents in order.
      await t.waitFor(() => assert.ok(calls.length >= 2, 'the first pass to complete'), { timeout: PASS_TIMEOUT });
      await delay(300);
      assert.ok(calls.length >= 2, 'at least one full pass ran');
      for (let i = 0; i + 1 < calls.length; i += 2) {
        assert.deepStrictEqual(calls.slice(i, i + 2), ['backend', 'client'], `pass ${i / 2} covers both dependents in order`);
      }
    } finally {
      propagation.close();
    }
  });

  // ---- restoreRegistrySpecs (the publish-day inverse)
  test('restoreRegistrySpecs plans the linked version for file: specs and skips registry specs', async () => {
    const scratch = mkTmp('omega-restore-');
    // A fake linked package whose version the flip derives
    const pkgDir = path.join(scratch, 'monorepo', 'packages', 'client');
    fs.mkdirSync(pkgDir, { recursive: true });
    fs.writeFileSync(path.join(pkgDir, 'package.json'), JSON.stringify({ name: '@omega.js/client', version: '0.1.0' }));

    const brand = path.join(scratch, 'brand');
    const targetDir = path.join(brand, 'targets', 'site');
    fs.mkdirSync(targetDir, { recursive: true });
    fs.writeFileSync(path.join(brand, 'package.json'), JSON.stringify({ name: 'brand', private: true, workspaces: ['targets/*'] }));
    fs.writeFileSync(path.join(targetDir, 'package.json'), JSON.stringify({
      name: 'site',
      dependencies: {
        '@omega.js/client': `file:${path.relative(targetDir, pkgDir).split(path.sep).join('/')}`,
        '@omega.js/web': '^0.1.0',
      },
    }));

    const actions = await local.restoreRegistrySpecs({ dir: targetDir, dryRun: true });
    assert.deepStrictEqual(actions.map(({ name, spec, action }) => ({ name, spec, action })), [
      { name: '@omega.js/client', spec: '0.1.0', action: 'flip' },
      { name: '@omega.js/web', spec: '^0.1.0', action: 'skip' },
    ]);

    // Explicit range override wins over the derived version, verbatim
    const overridden = await local.restoreRegistrySpecs({ dir: targetDir, dryRun: true, range: '^0.2.0' });
    assert.strictEqual(overridden.find((action) => action.name === '@omega.js/client').spec, '^0.2.0');

    // dryRun writes nothing: the file: spec survives verbatim
    const manifest = JSON.parse(fs.readFileSync(path.join(targetDir, 'package.json'), 'utf8'));
    assert.ok(manifest.dependencies['@omega.js/client'].startsWith('file:'));
  });

  test('restoreRegistrySpecs writes the EXACT version, never a caret', async () => {
    const scratch = mkTmp('omega-restore-exact-');
    const pkgDir = path.join(scratch, 'monorepo', 'packages', 'client');
    fs.mkdirSync(pkgDir, { recursive: true });
    fs.writeFileSync(path.join(pkgDir, 'package.json'), JSON.stringify({ name: '@omega.js/client', version: '0.3.0' }));

    const brand = path.join(scratch, 'brand');
    const targetDir = path.join(brand, 'targets', 'site');
    fs.mkdirSync(targetDir, { recursive: true });
    fs.writeFileSync(path.join(brand, 'package.json'), JSON.stringify({ name: 'brand', private: true, workspaces: ['targets/*'] }));
    fs.writeFileSync(path.join(targetDir, 'package.json'), JSON.stringify({
      name: 'site',
      dependencies: {
        '@omega.js/client': `file:${path.relative(targetDir, pkgDir).split(path.sep).join('/')}`,
      },
    }));

    // The plan carries the bare version: a caret would let this target float
    // ahead of its siblings the moment the family releases again
    const planned = await local.restoreRegistrySpecs({ dir: targetDir, dryRun: true });
    assert.deepStrictEqual(planned.map(({ name, spec, action }) => ({ name, spec, action })), [
      { name: '@omega.js/client', spec: '0.3.0', action: 'flip' },
    ]);

    // The planned spec IS the string the flip writes (it takes it
    // verbatim); the write leg itself stays out of this test because its
    // install resolves the family from the REGISTRY, which no offline run can
    // do for an unpublished version.

    // An explicit range still wins verbatim: the caller owns that string
    const overridden = await local.restoreRegistrySpecs({ dir: targetDir, dryRun: true, range: '^9.9.9' });
    assert.strictEqual(overridden.find((action) => action.name === '@omega.js/client').spec, '^9.9.9');
  });

  test('linkLocalPackages writes the BRAND\'s own lockfile when the brand sits inside an outer workspace', async () => {
    const { outer, brand, targetA } = makeNestedBrand({ '@omega.js/client': '*' });
    await local.linkLocalPackages({ dir: targetA, monorepoRoot: FAKE_MONOREPO, env: npmEnv() });

    const spec = JSON.parse(fs.readFileSync(path.join(targetA, 'package.json'), 'utf8')).dependencies['@omega.js/client'];
    const lock = JSON.parse(fs.readFileSync(path.join(brand, 'package-lock.json'), 'utf8'));
    const expectedLink = path.relative(brand, fs.realpathSync(path.join(FAKE_MONOREPO, 'packages', 'client'))).split(path.sep).join('/');

    assert.strictEqual(lock.packages['node_modules/@omega.js/client'].link, true, 'the brand lock carries the link');
    assert.strictEqual(lock.packages['node_modules/@omega.js/client'].resolved, expectedLink);
    assert.strictEqual(lock.packages['targets/target-a'].dependencies['@omega.js/client'], spec, 'and records the flipped spec');
    assert.ok(fs.existsSync(path.join(outer, 'package-lock.json')), 'npm still wrote the outer lock (the climb the helper answers)');
  });

  test('restoreRegistrySpecs regenerates the BRAND\'s lockfile, dropping the stale link npm would otherwise keep', async () => {
    const { brand, targetA } = makeLinkedBrand();

    await withRegistry(async ({ url, env }) => {
      const actions = await local.restoreRegistrySpecs({ dir: targetA, env });
      assert.deepStrictEqual(actions.map(({ name, spec, action }) => ({ name, spec, action })), [
        { name: '@omega.js/client', spec: '0.1.0', action: 'flip' },
      ]);

      const lock = JSON.parse(fs.readFileSync(path.join(brand, 'package-lock.json'), 'utf8'));
      const entry = lock.packages['node_modules/@omega.js/client'];
      assert.strictEqual(entry.link, undefined, 'no link left');
      assert.strictEqual(entry.version, '0.1.0');
      assert.strictEqual(entry.resolved, `${url}/@omega.js/client/-/0.1.0.tgz`, 'resolved from the registry');
      assert.strictEqual(lock.packages['../../linked-client'], undefined, 'the link target entry is gone too');
      assert.doesNotThrow(() => assertBrandLockfile({ root: brand }), 'the deploy gate accepts it');
    });
  });

  test('restoreRegistrySpecs prunes the lock BEFORE the install, so no @omega.js package stays linked', async () => {
    // A STANDALONE brand (the real consumer topology): nested, npm's tree install
    // climbs to the outer root and never writes the brand's node_modules at all.
    const { brand, targetA } = standalone(makeLinkedBrand());

    await withRegistry(async ({ env }) => {
      await local.restoreRegistrySpecs({ dir: targetA, env });

      const installed = path.join(brand, 'node_modules/@omega.js/client');
      assert.strictEqual(fs.lstatSync(installed).isSymbolicLink(), false, `${installed} is still a link`);
      assert.strictEqual(local.resolveLinkedMonorepo(brand), null);
    });
  });

  test('restoreRegistrySpecs with nothing to flip fails loudly on a tree that is still linked', async () => {
    // The playground's real failure shape: registry specs, a registry lock, and
    // a node_modules copy that is still a symlink into the checkout.
    const { brand, targetA, linked } = standalone(makeLinkedBrand());

    await withRegistry(async ({ env }) => {
      await local.restoreRegistrySpecs({ dir: targetA, env });

      const installed = path.join(brand, 'node_modules/@omega.js/client');
      fs.rmSync(installed, { recursive: true });
      fs.symlinkSync(linked, installed);

      await assert.rejects(local.restoreRegistrySpecs({ dir: targetA, env }), { message: `omega i live left ${installed} linked into ${linked}` });
      // A plan writes nothing, so it verifies nothing
      await local.restoreRegistrySpecs({ dir: targetA, dryRun: true, env });
    });
  });

  test('restoreRegistrySpecs with nothing to flip still heals a lock that disagrees, and leaves an agreeing one alone', async () => {
    // The playground's state after the first 0.51.0 flip: registry specs, and a
    // brand lock that still says link. `omega i live` is the fix the gate names,
    // so it has to work here too.
    const { scratch, brand, targetA } = makeNestedBrand({ '@omega.js/client': '0.1.0' });
    const linked = path.join(scratch, 'linked-client');
    fs.mkdirSync(linked, { recursive: true });
    fs.writeFileSync(path.join(linked, 'package.json'), JSON.stringify({ name: '@omega.js/client', version: '0.1.0' }));
    writeStaleLinkLock(brand, '../../linked-client');

    await withRegistry(async ({ url, requests, env }) => {
      const actions = await local.restoreRegistrySpecs({ dir: targetA, env });
      assert.deepStrictEqual(actions.map(({ action }) => action), ['skip']);
      const lock = JSON.parse(fs.readFileSync(path.join(brand, 'package-lock.json'), 'utf8'));
      assert.strictEqual(lock.packages['node_modules/@omega.js/client'].resolved, `${url}/@omega.js/client/-/0.1.0.tgz`);
      assert.doesNotThrow(() => assertBrandLockfile({ root: brand }));

      // A rerun on the healed lock asks npm nothing at all
      requests.length = 0;
      const before = fs.readFileSync(path.join(brand, 'package-lock.json'), 'utf8');
      await local.restoreRegistrySpecs({ dir: targetA, env });
      assert.deepStrictEqual(requests, [], 'no registry call on an agreeing lock');
      assert.strictEqual(fs.readFileSync(path.join(brand, 'package-lock.json'), 'utf8'), before);
    });
  });

  test('regenerateLockfile prunes a STALE workspace entry (a renamed target) so npm cannot re-create the link it declares', async () => {
    // A brand whose `targets/website` is `targets/web` on disk, its lock still
    // carrying the first folder's entry, which declares a `file:` spec. npm's lock-only run honors that entry and links it again.
    const { scratch, brand } = makeNestedBrand({ '@omega.js/client': '0.1.0' });
    const linked = path.join(scratch, 'linked-client');
    fs.mkdirSync(linked, { recursive: true });
    fs.writeFileSync(path.join(linked, 'package.json'), JSON.stringify({ name: '@omega.js/client', version: '0.1.0' }));
    fs.writeFileSync(path.join(brand, 'package-lock.json'), JSON.stringify({
      name: 'nested-brand',
      lockfileVersion: 3,
      requires: true,
      packages: {
        '': { name: 'nested-brand', workspaces: ['targets/*'] },
        '../../linked-client': { name: '@omega.js/client', version: '0.1.0' },
        'node_modules/@omega.js/client': { resolved: '../../linked-client', link: true },
        'node_modules/nested-target-a': { resolved: 'targets/target-a', link: true },
        'node_modules/old-website': { resolved: 'targets/website', link: true },
        'targets/target-a': { name: 'nested-target-a', dependencies: { '@omega.js/client': '0.1.0' } },
        'targets/website': { name: 'old-website', extraneous: true, dependencies: { '@omega.js/client': 'file:../../../../linked-client' } },
        'targets/website/node_modules/left-pad': { version: '1.3.0', extraneous: true },
      },
    }, null, 2));

    await withRegistry(async ({ url, env }) => {
      const lines = [];
      await regenerateLockfile({ root: brand, env, log: (line) => lines.push(line) });

      const lock = JSON.parse(fs.readFileSync(path.join(brand, 'package-lock.json'), 'utf8'));
      assert.strictEqual(lock.packages['node_modules/@omega.js/client'].link, undefined, 'no link re-created');
      assert.strictEqual(lock.packages['node_modules/@omega.js/client'].resolved, `${url}/@omega.js/client/-/0.1.0.tgz`);
      assert.strictEqual(lock.packages['targets/website'], undefined, 'the stale workspace entry is gone');
      assert.strictEqual(lock.packages['targets/website/node_modules/left-pad'], undefined, 'and everything under it');
      assert.strictEqual(lock.packages['node_modules/old-website'], undefined, 'and the link that pointed at it');
      assert.ok(lock.packages['targets/target-a'], 'the live workspace stays');
      assert.ok(lines.some((line) => line.includes('targets/website')), `the prune is logged (got ${JSON.stringify(lines)})`);
      assert.doesNotThrow(() => assertBrandLockfile({ root: brand }));
    });
  });

  // ---- A lock omega writes takes what the person's own npm settings take
  test('regenerateLockfile locks a listed name at its day-old release, and the rest at the one past the person\'s wait', { skip: NO_EXCLUDE_LIST }, async () => {
    const { brand } = standalone(makeNestedBrand({ own: '^1.0.0', dep: '^1.0.0' }));

    await withRegistry(async ({ env }) => {
      await regenerateLockfile({ root: brand, env });
      assert.deepStrictEqual(lockedVersions(brand, 'own', 'dep'), { own: '1.1.0', dep: '1.0.0' });
    }, youngReleases(), WAITS_BUT_OWN);
  });

  test('restoreRegistrySpecs installs and locks what the person\'s npm takes', { skip: NO_EXCLUDE_LIST }, async () => {
    const { brand, targetA } = standalone(makeLinkedBrand({ own: '^1.0.0', dep: '^1.0.0' }));

    await withRegistry(async ({ env }) => {
      await local.restoreRegistrySpecs({ dir: targetA, env });
      assert.deepStrictEqual(installedVersions(brand, 'own', 'dep'), { own: '1.1.0', dep: '1.0.0' }, 'the installed copies');
      assert.deepStrictEqual(lockedVersions(brand, 'own', 'dep'), { own: '1.1.0', dep: '1.0.0' }, 'the lock');
    }, youngReleases(), WAITS_BUT_OWN);
  });

  test('linkLocalPackages installs and locks what the person\'s npm takes', { skip: NO_EXCLUDE_LIST }, async () => {
    const { brand, targetA } = standalone(makeNestedBrand({ '@omega.js/client': '*', own: '^1.0.0', dep: '^1.0.0' }));

    await withRegistry(async ({ env }) => {
      await local.linkLocalPackages({ dir: targetA, monorepoRoot: FAKE_MONOREPO, env });
      assert.deepStrictEqual(installedVersions(brand, 'own', 'dep'), { own: '1.1.0', dep: '1.0.0' }, 'the installed copies');
      assert.deepStrictEqual(lockedVersions(brand, 'own', 'dep'), { own: '1.1.0', dep: '1.0.0' }, 'the lock');
    }, youngReleases(), WAITS_BUT_OWN);
  });

  test('regenerateLockfile locks a day-old release where nothing sets a wait', async () => {
    const { brand } = standalone(makeNestedBrand({ dep: '^1.0.0' }));

    await withRegistry(async ({ env }) => {
      await regenerateLockfile({ root: brand, env });
      assert.deepStrictEqual(lockedVersions(brand, 'dep'), { dep: '1.1.0' });
    }, youngReleases());
  });

  test('regenerateLockfile keeps a day-old release the lock already names', async () => {
    const { brand } = standalone(makeNestedBrand({ dep: '^1.0.0' }));

    await withRegistry(async ({ env }) => {
      await lockWithNpm(brand, env, '--min-release-age=0');
      assert.deepStrictEqual(lockedVersions(brand, 'dep'), { dep: '1.1.0' }, 'the lock an npm told to wait no days wrote');

      await regenerateLockfile({ root: brand, env });
      assert.deepStrictEqual(lockedVersions(brand, 'dep'), { dep: '1.1.0' });
    }, youngReleases(), WAITS_BUT_OWN);
  });

  test('regenerateLockfile refuses a range only a day-old release satisfies, naming it, and puts the old lock back as it was', async () => {
    const { brand } = standalone(makeNestedBrand({ dep: '^1.1.0' }));
    const lockFile = path.join(brand, 'package-lock.json');
    // The spacing no npm writes: a lock npm rewrote would lose it
    const old = `${JSON.stringify({ name: 'nested-brand', lockfileVersion: 3, requires: true, packages: { '': { name: 'nested-brand', workspaces: ['targets/*'] } } }, null, 5)}\n\n`;
    fs.writeFileSync(lockFile, old);

    // The wait is a written date: every npm holds one, and npm before 11.10 ignores a written age
    await withRegistry(async ({ env }) => {
      await assert.rejects(regenerateLockfile({ root: brand, env }), { message: /\bdep@\^1\.1\.0/ });
      assert.strictEqual(fs.readFileSync(lockFile, 'utf8'), old);
    }, youngReleases(), `before=${day(7)}\n`);
  });

  test('regenerateLockfile that fails leaves a lock a person saved while npm ran as it is, and one line says so', async (t) => {
    const { brand } = makeNestedBrand({ dep: '^1.0.0' });
    const lockFile = path.join(brand, 'package-lock.json');
    writeStaleLinkLock(brand, 'gone');
    const saved = '{ "lockfileVersion": 3, "packages": {} }\n';
    const env = await failingRegistry(t, () => fs.writeFileSync(lockFile, saved));
    const lines = [];

    await assert.rejects(regenerateLockfile({ root: brand, env, log: (line) => lines.push(line) }), { message: /\bE404\b/ });

    assert.strictEqual(fs.readFileSync(lockFile, 'utf8'), saved);
    assert.strictEqual(lines.filter((line) => line.includes('package-lock.json was saved while npm ran')).length, 1, lines.join('\n'));
  });

  // ---- A flip ahead of a manifest that cannot be read
  for (const { verb, brandOf, flip } of FLIPS) {
    test(`${verb} stops before it changes the first target when a later one has a package.json that does not parse, and names the file`, async () => {
      const { brand, targetA } = brandOf();
      const broken = path.join(brand, 'targets', 'target-b', 'package.json');
      jetpack.write(broken, '{ "name": "nested-target-b", ');
      const before = brandFiles(brand);
      const lines = [];
      const say = (line) => lines.push(line);

      await withRegistry(async ({ env }) => {
        await assert.rejects(flip({ dir: targetA, env, logger: { log: say, warn: say } }), (error) => error.message.includes(broken));
      });

      assert.deepStrictEqual(brandFiles(brand), before);
      assert.deepStrictEqual(lines, [], 'no target was flipped, so nothing went back');
    });
  }

  // ---- A flip whose install fails
  for (const { verb, brandOf, flip } of FLIPS) {
    test(`${verb} whose install fails leaves what a person saved while npm ran, one line names each, and every other file goes back`, async (t) => {
      const { brand, targetA } = brandOf({ dep: '^1.0.0' });
      const targetB = path.join(brand, 'targets', 'target-b');
      fs.cpSync(targetA, targetB, { recursive: true });
      fs.writeFileSync(path.join(targetB, 'package.json'), fs.readFileSync(path.join(targetB, 'package.json'), 'utf8').replace('target-a', 'target-b'));
      const before = brandFiles(brand);
      const saved = {
        'targets/target-a/package.json': '{ "name": "nested-target-a", "version": "0.0.2", "private": true }\n',
        'package-lock.json': '{ "lockfileVersion": 3, "packages": {} }\n',
      };
      const env = await failingRegistry(t, () => Object.entries(saved).forEach(([file, text]) => fs.writeFileSync(path.join(brand, file), text)));
      const lines = [];
      const say = (line) => lines.push(line);

      await assert.rejects(flip({ dir: targetA, env, logger: { log: say, warn: say } }), { message: /npm install/ });

      assert.deepStrictEqual(brandFiles(brand), { ...before, ...saved });
      const stays = lines.filter((line) => line.includes('was saved while npm ran'));
      assert.deepStrictEqual(stays.map((line) => line.split(' ')[0]).sort(), Object.keys(saved).sort(), lines.join('\n'));
    });

    test(`${verb} whose install fails after npm wrote the lock leaves the brand as it was`, async () => {
      const { brand, targetA } = brandOf();
      // npm runs the brand's own install script last of all, with its lock in place
      const root = path.join(brand, 'package.json');
      fs.writeFileSync(root, JSON.stringify({ ...JSON.parse(fs.readFileSync(root, 'utf8')), scripts: { postinstall: 'cp package-lock.json npms-own.json && exit 7' } }));
      const before = brandFiles(brand);

      await withRegistry(async ({ env }) => {
        await assert.rejects(flip({ dir: targetA, env }));
      });

      assert.ok(fs.existsSync(path.join(brand, 'npms-own.json')), 'npm had written its lock');
      assert.deepStrictEqual(brandFiles(brand), before);
    });
  }

  // ---- The way each of the three installs goes, npm's own work behind every stand-in
  test('with npu on the PATH, every install of a link, a restore and a lock is npu\'s', { skip: NO_RECORDED_TOOLS }, async () => {
    const linked = standalone(makeNestedBrand({ '@omega.js/client': '*' }));
    const restored = standalone(makeLinkedBrand());
    const locked = standalone(makeNestedBrand({ '@omega.js/client': '0.1.0' }));
    const install = { install: { runs: OWN_NPM } };

    await withRegistry(async (registry) => {
      for (const [name, run] of Object.entries({
        linkLocalPackages: (env) => local.linkLocalPackages({ dir: linked.targetA, monorepoRoot: FAKE_MONOREPO, env }),
        restoreRegistrySpecs: (env) => local.restoreRegistrySpecs({ dir: restored.targetA, env }),
        regenerateLockfile: (env) => regenerateLockfile({ root: locked.brand, env }),
      })) {
        const { env: { PATH }, ran } = recordTools({ npu: install, sfw: {}, npm: install });

        await run({ ...registry.env, PATH });

        const installs = ran().filter((command) => command.includes(' install'));
        assert.ok(installs.length > 0, `${name} installed nothing`);
        assert.deepStrictEqual(installs.filter((command) => !command.startsWith('npu install')), [], name);
      }
    });
  });
});
