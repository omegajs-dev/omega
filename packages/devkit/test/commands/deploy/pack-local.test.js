// src/pack-local.js: the ONE pack step every snapshot deploy rides. Real npm in throwaway dirs,
// since only it can answer for its own resolution of the staged shape; every fixture is offline
// (file: specs, local tarballs, a registry on a loopback port). The first cases are a backend target's
// shape, the workspace-root and two-hop ones what a BRAND root and the runner's second stage need.

const assert = require('node:assert/strict');
const { describe, test, mkTmp, start, runOk } = require('@omega.js/devkit/test');
const { startRegistry, npmEnv, writeLock } = require('@omega.js/devkit/test/loopback-registry');
const fs = require('node:fs');
const path = require('node:path');
const { stripVTControlCharacters } = require('node:util');
const jetpack = require('fs-jetpack');
const { stageLocalPackages } = require('../../../src/pack-local.js');
const { day, agedPackage } = require('../../lib/_aged-package.js');

// The user file of a person whose npm takes no release of the last seven days
const WAITS = `before=${day(7)}\n`;

/** A package with one old release that asks for others. */
const asking = (name, manifest) => ({ ...agedPackage(name, { '1.0.0': 60 }), manifest });

// What a registry holds since the brands locked: every release of `dep` is past the wait, and `extra`'s newest is a day old
const RELEASES = {
  dep: agedPackage('dep', { '1.0.0': 60, '1.1.0': 50, '2.0.0': 40, '2.1.0': 30 }),
  extra: agedPackage('extra', { '1.0.0': 60, '1.1.0': 20, '1.2.0': 1 }),
  asker: asking('asker', { dependencies: { dep: '^1.0.0' } }),
  'asker-two': asking('asker-two', { dependencies: { dep: '^2.0.0' } }),
  plugin: asking('plugin', { peerDependencies: { dep: '^1.0.0' } }),
  host: asking('host', { dependencies: { dep: '^1.0.0', plugin: '^1.0.0' } }),
};

/** A registry holding RELEASES, up until the case ends. */
async function openRegistry(t) {
  const registry = await startRegistry(RELEASES);
  t.after(registry.close);
  return registry;
}

/** Write a package.json, the trailing newline npm writes included. */
function writeManifest(dir, manifest) {
  jetpack.write(path.join(dir, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);
}

/** A tiny real package on disk. */
function writePackage(dir, manifest) {
  writeManifest(dir, { private: true, main: 'index.js', ...manifest });
  jetpack.write(path.join(dir, 'index.js'), 'module.exports = 1;\n');
}

// The build of a linked package: dist/ made again from src/, and one line for each time it ran
const BUILD = `const fs = require('node:fs');
fs.appendFileSync('builds.log', 'built\\n');
fs.rmSync('dist', { recursive: true, force: true });
fs.cpSync('src', 'dist', { recursive: true });
`;

/**
 * Stage a folder that links one package with a build, and read what was packed.
 * @param {number|null} distAge - How many seconds the package's dist is younger than its source, or null for no dist
 * @returns {Promise<{ packed: string, builds: string }>} The module in the tarball, and a line per build that ran
 */
async function packBuilt(distAge) {
  const tmp = mkTmp('omega-pack-local-');
  const pkg = path.join(tmp, 'fakepkg');
  writeManifest(pkg, { name: '@omega.js/fakepkg', version: '1.0.0', private: true, main: 'dist/index.js', files: ['dist'], scripts: { prepare: 'node build.js' } });
  jetpack.write(path.join(pkg, 'build.js'), BUILD);
  jetpack.write(path.join(pkg, 'builds.log'), '');
  jetpack.write(path.join(pkg, 'src', 'index.js'), 'the source');
  fs.utimesSync(path.join(pkg, 'src', 'index.js'), 2000, 2000);
  if (distAge !== null) {
    jetpack.write(path.join(pkg, 'dist', 'index.js'), 'the dist as it stood');
    fs.utimesSync(path.join(pkg, 'dist', 'index.js'), 2000 + distAge, 2000 + distAge);
  }
  const dir = path.join(tmp, 'functions');
  writeManifest(dir, { name: 'test-functions', version: '0.0.1', private: true, dependencies: { '@omega.js/fakepkg': 'file:../fakepkg' } });

  await stageLocalPackages({ dir, env: npmEnv() });

  const tarball = path.join(dir, 'omega_modules', 'omega.js-fakepkg-1.0.0.tgz');
  return { packed: runOk('tar', ['-xzOf', tarball, 'package/dist/index.js']), builds: jetpack.read(path.join(pkg, 'builds.log')) };
}

const read = (file) => jetpack.read(file, 'json');

/** A folder's manifest and its lock as they are on disk, each undefined where there is none. */
const filesOf = (dir) => ['package.json', 'package-lock.json'].map((file) => jetpack.read(path.join(dir, file)));

/** Each place in a folder's lock to the version there; none where it has no lock. */
const lockedIn = (dir) => Object.fromEntries(Object.entries(read(path.join(dir, 'package-lock.json'))?.packages ?? {})
  .filter(([place]) => place)
  .map(([place, { version }]) => [place, version]));

/**
 * A brand that links nothing, its backend staged as a deploy leaves it: `dist/`
 * holds the manifest alone.
 * @param {{ backend: object, app?: object, overrides?: object }} brand - What the backend depends on, what a second
 *   target does, and the root's overrides.
 * @returns {{ brandRoot: string, dist: string }}
 */
function buildUnlinked({ backend, app, overrides }) {
  const brandRoot = path.join(mkTmp('omega-pack-local-'), 'brand');
  const dist = path.join(brandRoot, 'targets', 'backend', 'dist');
  writeManifest(brandRoot, { name: 'brand', version: '0.0.1', private: true, workspaces: ['targets/*'], overrides });
  writeManifest(path.dirname(dist), { name: 'brand-backend', version: '0.0.1', private: true, dependencies: backend });
  writeManifest(dist, { name: 'brand-backend-functions', version: '0.0.1', private: true, dependencies: backend });
  if (app) writeManifest(path.join(brandRoot, 'targets', 'app'), { name: 'brand-app', version: '0.0.1', private: true, dependencies: app });
  return { brandRoot, dist };
}

/**
 * A backend used alone, staged the same way.
 * @param {object} manifest - What its package.json holds beside its name.
 * @param {string} [parent] - The folder it sits in.
 * @returns {{ root: string, dist: string }}
 */
function buildAlone(manifest, parent = mkTmp('omega-pack-local-')) {
  const root = path.join(parent, 'backend');
  const dist = path.join(root, 'dist');
  writeManifest(root, { name: 'alone', version: '0.0.1', private: true, ...manifest });
  writeManifest(dist, { name: 'alone-functions', version: '0.0.1', private: true, dependencies: manifest.dependencies });
  return { root, dist };
}

/** Check that Google's install takes an upload: `npm ci` refuses a lock that does not fit its manifest. */
async function assertInstalls(dist, env) {
  // Awaited, never a sync run: the registry npm reads is in this process
  const install = start('npm', ['ci', '--dry-run', '--no-audit', '--no-fund'], { cwd: dist, env });
  assert.strictEqual((await install.done).status, 0, install.output());
}

/**
 * A brand-shaped fixture: two linked packages (one pulling the other through a
 * node_modules symlink), a workspace root that links one directly, and a member
 * target that links it at its own depth.
 * @param {string} tmp - The throwaway base dir.
 * @param {{ type?: string, own?: object, omega?: object }} [options] - The member's type, and what it and the package
 *   it links take from a registry.
 * @returns {{ brandRoot: string, member: string }} The brand root and its member.
 */
function buildBrand(tmp, { type = 'web', own, omega } = {}) {
  const libb = path.join(tmp, 'packages', 'libb');
  const liba = path.join(tmp, 'packages', 'liba');
  writePackage(libb, { name: '@omega.js/libb', version: '0.1.0' });
  writePackage(liba, { name: '@omega.js/liba', version: '1.0.0', dependencies: { '@omega.js/libb': '^0.1.0', ...omega } });
  jetpack.dir(path.join(liba, 'node_modules', '@omega.js'));
  fs.symlinkSync(libb, path.join(liba, 'node_modules', '@omega.js', 'libb'), 'dir');

  const brandRoot = path.join(tmp, 'brand');
  writeManifest(brandRoot, {
    name: 'brand',
    version: '0.0.1',
    private: true,
    workspaces: ['targets/*'],
    devDependencies: { '@omega.js/liba': 'file:../packages/liba' },
  });

  const member = path.join(brandRoot, 'targets', type);
  writeManifest(member, {
    name: `brand-${type}`,
    version: '0.0.1',
    private: true,
    dependencies: { '@omega.js/liba': 'file:../../../packages/liba', ...own },
  });

  return { brandRoot, member };
}

/**
 * That brand as its laptop holds it, with a lock naming `dep` 1.0.0. The package it links takes `extra`,
 * which no lock names: npm reads nothing past a link.
 * @param {string} tmp - The throwaway base dir.
 * @param {object} registry - What openRegistry answered.
 * @returns {{ brandRoot: string, member: string }} The brand root and its backend.
 */
function buildLocked(tmp, registry) {
  const brand = buildBrand(tmp, { type: 'backend', own: { dep: '^1.0.0' }, omega: { extra: '^1.0.0' } });
  const { name, version, dependencies } = read(path.join(tmp, 'packages', 'liba', 'package.json'));
  writeLock(brand.brandRoot, registry, {
    '../packages/liba': { name, version, dependencies },
    'node_modules/@omega.js/liba': { resolved: '../packages/liba', link: true },
    'node_modules/dep': '1.0.0',
  });
  return brand;
}

describe('pack-local', () => {
  test('stages the file: deps pointing OUTSIDE the dir, and restores them verbatim', async () => {
    const tmp = mkTmp('omega-pack-local-');

    // A tiny real package OUTSIDE the staged dir...
    writePackage(path.join(tmp, 'fakepkg'), { name: '@omega.js/fakepkg', version: '1.0.0' });

    // ...referenced the way a functions dir does it
    const dir = path.join(tmp, 'functions');
    writeManifest(dir, {
      name: 'test-functions',
      version: '0.0.1',
      private: true,
      dependencies: { '@omega.js/fakepkg': 'file:../fakepkg' },
    });

    const staging = await stageLocalPackages({ dir, env: npmEnv() });

    assert.deepStrictEqual(staging.staged, ['@omega.js/fakepkg']);
    assert.strictEqual(read(path.join(dir, 'package.json')).dependencies['@omega.js/fakepkg'], 'file:omega_modules/omega.js-fakepkg-1.0.0.tgz');
    assert.strictEqual(jetpack.exists(path.join(dir, 'omega_modules', 'omega.js-fakepkg-1.0.0.tgz')), 'file');

    const lock = read(path.join(dir, 'package-lock.json'));
    assert.ok(lock, 'lockfile generated for the staged shape');
    assert.ok(lock.packages['node_modules/@omega.js/fakepkg'], 'lockfile resolves the staged tarball');

    await staging.restore();
    assert.strictEqual(read(path.join(dir, 'package.json')).dependencies['@omega.js/fakepkg'], 'file:../fakepkg');
    assert.strictEqual(jetpack.exists(path.join(dir, 'package-lock.json')), false, 'lockfile absent again (none existed before)');
    assert.strictEqual(jetpack.exists(path.join(dir, 'omega_modules')), false, 'staging dir removed');
  });

  test('a dir with no outside file: deps and no lock above it stages nothing, and is locked past the person\'s own wait', async (t) => {
    const registry = await openRegistry(t);
    const dir = path.join(mkTmp('omega-pack-local-'), 'functions');
    writeManifest(dir, { name: 'fns', version: '1.0.0', private: true, dependencies: { extra: '^1.0.0' } });
    const before = filesOf(dir);

    const staging = await stageLocalPackages({ dir, env: npmEnv(registry, WAITS) });

    assert.deepStrictEqual(staging.staged, []);
    assert.strictEqual(jetpack.exists(path.join(dir, 'omega_modules')), false, 'nothing staged');
    assert.deepStrictEqual(lockedIn(dir), { 'node_modules/extra': '1.1.0' });

    await staging.restore();
    assert.deepStrictEqual(filesOf(dir), before, 'the manifest as it was, and no lock');
  });

  test('a dir with no outside file: deps and a lock of its own is left as it is', async (t) => {
    const registry = await openRegistry(t);
    const dir = path.join(mkTmp('omega-pack-local-'), 'functions');
    writeManifest(dir, { name: 'fns', version: '1.0.0', private: true, dependencies: { dep: '^1.0.0' } });
    // A lock any npm would write again, since it lacks what the manifest asks for
    writeLock(dir, registry, {});
    const before = filesOf(dir);

    const staging = await stageLocalPackages({ dir, env: npmEnv(registry, WAITS) });

    assert.deepStrictEqual(staging.staged, []);
    assert.deepStrictEqual(filesOf(dir), before);
  });

  test('a linked @omega.js dep of a packed package rides too, so the lock never asks the registry', async () => {
    const tmp = mkTmp('omega-pack-local-');

    // A local @omega.js package that exists NOWHERE but this disk: the
    // registry-404 shape (client under the publish latch)
    const depDir = path.join(tmp, 'workspace', 'faketransitive');
    writePackage(depDir, { name: '@omega.js/faketransitive', version: '0.1.0' });

    // The framework package declares it by REGISTRY spec (that is how
    // @omega.js/backend spells @omega.js/client) and resolves it through a
    // node_modules SYMLINK, the local-era shape npm workspaces make
    const pkgDir = path.join(tmp, 'fakeframework');
    writePackage(pkgDir, {
      name: '@omega.js/fakeframework',
      version: '1.0.0',
      dependencies: { '@omega.js/faketransitive': '^0.1.0' },
    });
    jetpack.dir(path.join(pkgDir, 'node_modules', '@omega.js'));
    fs.symlinkSync(depDir, path.join(pkgDir, 'node_modules', '@omega.js', 'faketransitive'), 'dir');

    const dir = path.join(tmp, 'functions');
    writeManifest(dir, {
      name: 'test-functions',
      version: '0.0.1',
      private: true,
      dependencies: { '@omega.js/fakeframework': 'file:../fakeframework' },
    });

    const staging = await stageLocalPackages({ dir, env: npmEnv() });

    assert.deepStrictEqual(staging.staged, ['@omega.js/fakeframework', '@omega.js/faketransitive']);
    assert.strictEqual(jetpack.exists(path.join(dir, 'omega_modules', 'omega.js-fakeframework-1.0.0.tgz')), 'file');
    assert.strictEqual(jetpack.exists(path.join(dir, 'omega_modules', 'omega.js-faketransitive-0.1.0.tgz')), 'file');

    // The framework tarball still declares `^0.1.0` internally, so only an
    // override redirects that NESTED resolution to the artifact beside it
    const staged = read(path.join(dir, 'package.json'));
    assert.strictEqual(staged.dependencies['@omega.js/fakeframework'], 'file:omega_modules/omega.js-fakeframework-1.0.0.tgz');
    assert.strictEqual(staged.overrides['@omega.js/faketransitive'], 'file:omega_modules/omega.js-faketransitive-0.1.0.tgz');

    const locked = read(path.join(dir, 'package-lock.json')).packages['node_modules/@omega.js/faketransitive'];
    assert.ok(locked, 'the linked dependency is in the lockfile');
    assert.strictEqual(locked.resolved, 'file:omega_modules/omega.js-faketransitive-0.1.0.tgz');

    await staging.restore();
    assert.strictEqual(read(path.join(dir, 'package.json')).overrides, undefined, 'staging overrides never survive the restore');
    assert.strictEqual(jetpack.exists(path.join(dir, 'omega_modules')), false, 'staging dir removed');
  });

  test('a dependency of a packed package is locked at the release past the person\'s own wait, never the day-old one', async (t) => {
    const registry = await startRegistry({ dep: agedPackage('dep', { '1.0.0': 60, '1.1.0': 1 }) });
    t.after(registry.close);
    const tmp = mkTmp('omega-pack-local-');
    writePackage(path.join(tmp, 'fakepkg'), { name: '@omega.js/fakepkg', version: '1.0.0', dependencies: { dep: '^1.0.0' } });
    const dir = path.join(tmp, 'functions');
    writeManifest(dir, { name: 'test-functions', version: '0.0.1', private: true, dependencies: { '@omega.js/fakepkg': 'file:../fakepkg' } });

    await stageLocalPackages({ dir, env: npmEnv(registry, WAITS) });

    assert.strictEqual(read(path.join(dir, 'package-lock.json')).packages['node_modules/dep'].version, '1.0.0');
  });

  // A build empties dist/ for a moment, under whatever runs from it
  test('a linked package whose dist is up to date is packed as it stands, and no build of it runs', async () => {
    assert.deepStrictEqual(await packBuilt(1), { packed: 'the dist as it stood', builds: '' });
  });

  for (const [label, distAge] of [['is behind its source', -1], ['is missing', null]]) {
    test(`a linked package whose dist ${label} is built once, then packed`, async () => {
      assert.deepStrictEqual(await packBuilt(distAge), { packed: 'the source', builds: 'built\n' });
    });
  }

  test('a failing stage restores first and throws, so nothing deploys from a half-staged folder', async () => {
    const tmp = mkTmp('omega-pack-local-');

    writePackage(path.join(tmp, 'fakepkg'), { name: '@omega.js/fakepkg', version: '1.0.0' });

    // The pack succeeds, then the LOCK REGEN fails (a file: spec pointing at a
    // tarball that does not exist): the failure lands AFTER the manifest was
    // respelled on disk, which is exactly where the 404 landed
    const dir = path.join(tmp, 'functions');
    const original = `${JSON.stringify({
      name: 'test-functions',
      version: '0.0.1',
      private: true,
      dependencies: {
        '@omega.js/fakepkg': 'file:../fakepkg',
        'never-here': 'file:../missing-tarball.tgz',
      },
    }, null, 2)}\n`;
    jetpack.write(path.join(dir, 'package.json'), original);

    let message = '';
    try {
      await stageLocalPackages({ dir, env: npmEnv() });
    } catch (e) {
      message = e.message;
    }

    assert.ok(message, 'a failing stage throws, and the deploy stops');
    assert.match(message, /staging failed/i, `the error names the staging lane: ${message}`);
    assert.strictEqual(jetpack.read(path.join(dir, 'package.json')), original, 'manifest restored verbatim');
    assert.strictEqual(jetpack.exists(path.join(dir, 'omega_modules')), false, 'no half-staged tarballs left behind');
    assert.strictEqual(jetpack.exists(path.join(dir, 'package-lock.json')), false, 'no half-written lockfile left behind');
  });

  for (const [at, file] of ['package.json', 'package-lock.json'].entries()) {
    test(`a ${file} that a person saves while npm packs is not written over: the stage ends naming it, and stages nothing`, async () => {
      const tmp = mkTmp('omega-pack-local-');
      const dir = path.join(tmp, 'functions');
      // npm runs it ahead of the pack
      const save = path.join(tmp, 'save.js');
      jetpack.write(save, `require('node:fs').appendFileSync(${JSON.stringify(path.join(dir, file))}, '\\n');\n`);
      writePackage(path.join(tmp, 'fakepkg'), { name: '@omega.js/fakepkg', version: '1.0.0', scripts: { prepack: `node "${save}"` } });
      writeManifest(dir, { name: 'test-functions', version: '0.0.1', private: true, dependencies: { '@omega.js/fakepkg': 'file:../fakepkg' } });
      writeLock(dir, null, {});
      const saved = filesOf(dir);
      saved[at] += '\n';

      await assert.rejects(stageLocalPackages({ dir, env: npmEnv() }), (error) => {
        assert.ok(error.message.includes(`${file} was saved while omega packed`), error.message);
        return true;
      });

      assert.deepStrictEqual(filesOf(dir), saved);
      assert.strictEqual(jetpack.exists(path.join(dir, 'omega_modules')), false);
    });
  }

  test('a manifest that a person saves while it is staged stays as saved, one line names it and what its entries may name, and every other file goes back', async () => {
    const { brandRoot, member } = buildBrand(mkTmp('omega-pack-local-'));
    const before = filesOf(brandRoot);
    const manifest = path.join(member, 'package.json');
    const said = [];
    const staging = await stageLocalPackages({ dir: brandRoot, env: npmEnv(), log: (text) => said.push(stripVTControlCharacters(text)) });
    const saved = jetpack.read(manifest).replace('0.0.1', '0.0.2');
    jetpack.write(manifest, saved);

    await staging.restore();

    assert.strictEqual(jetpack.read(manifest), saved);
    assert.deepStrictEqual(filesOf(brandRoot), before);
    const named = said.filter((line) => line.includes('targets/web/package.json'));
    assert.strictEqual(named.length, 1, said.join('\n'));
    assert.match(named[0], /\bomega_modules\//);
  });

  test('a stop its caller has heard already ends the pack, restores, and is thrown as the stop it was', async () => {
    const tmp = mkTmp('omega-pack-local-');
    // npm runs it ahead of the pack
    writePackage(path.join(tmp, 'fakepkg'), { name: '@omega.js/fakepkg', version: '1.0.0', scripts: { prepack: 'sleep 30' } });
    const dir = path.join(tmp, 'functions');
    writeManifest(dir, { name: 'test-functions', version: '0.0.1', private: true, dependencies: { '@omega.js/fakepkg': 'file:../fakepkg' } });
    const original = jetpack.read(path.join(dir, 'package.json'));
    const stop = { asked: Promise.resolve({ signal: 'SIGTERM', rows: [] }) };

    await assert.rejects(stageLocalPackages({ dir, stop, env: npmEnv() }), { stopped: 'SIGTERM', exitCode: 143 });

    assert.strictEqual(jetpack.read(path.join(dir, 'package.json')), original);
    assert.strictEqual(jetpack.exists(path.join(dir, 'omega_modules')), false);
  });

  test('a workspace root stages its members too, each spec relative to ITS manifest', async () => {
    const tmp = mkTmp('omega-pack-local-');
    const { brandRoot, member: web } = buildBrand(tmp);
    const rootManifest = jetpack.read(path.join(brandRoot, 'package.json'));
    const memberManifest = jetpack.read(path.join(web, 'package.json'));

    const staging = await stageLocalPackages({ dir: brandRoot, env: npmEnv() });

    assert.deepStrictEqual(staging.staged, ['@omega.js/liba', '@omega.js/libb']);
    assert.strictEqual(jetpack.exists(path.join(brandRoot, 'omega_modules', 'omega.js-liba-1.0.0.tgz')), 'file');
    assert.strictEqual(jetpack.exists(path.join(brandRoot, 'omega_modules', 'omega.js-libb-0.1.0.tgz')), 'file');

    const root = read(path.join(brandRoot, 'package.json'));
    assert.strictEqual(root.devDependencies['@omega.js/liba'], 'file:omega_modules/omega.js-liba-1.0.0.tgz');
    assert.strictEqual(root.overrides['@omega.js/libb'], 'file:omega_modules/omega.js-libb-0.1.0.tgz');

    // The member's spec is relative to the MEMBER, never to the staged root
    const member = read(path.join(web, 'package.json'));
    assert.strictEqual(member.dependencies['@omega.js/liba'], 'file:../../omega_modules/omega.js-liba-1.0.0.tgz');
    assert.strictEqual(member.overrides, undefined, 'overrides belong to the install root only');

    const lock = read(path.join(brandRoot, 'package-lock.json'));
    assert.ok(lock, 'the install root carries the regenerated lockfile');
    assert.strictEqual(lock.packages['node_modules/@omega.js/liba'].resolved, 'file:omega_modules/omega.js-liba-1.0.0.tgz');
    assert.strictEqual(lock.packages['node_modules/@omega.js/libb'].resolved, 'file:omega_modules/omega.js-libb-0.1.0.tgz');

    await staging.restore();
    assert.strictEqual(jetpack.read(path.join(brandRoot, 'package.json')), rootManifest, 'root manifest restored byte-for-byte');
    assert.strictEqual(jetpack.read(path.join(web, 'package.json')), memberManifest, 'member manifest restored byte-for-byte');
    assert.strictEqual(jetpack.exists(path.join(brandRoot, 'omega_modules')), false, 'staging dir removed');
    assert.strictEqual(jetpack.exists(path.join(brandRoot, 'package-lock.json')), false, 'lockfile absent again');
  });

  test('second hop: a member of an already-staged tree COPIES the tarballs and packs nothing', async () => {
    const tmp = mkTmp('omega-pack-local-');
    const { brandRoot } = buildBrand(tmp);

    const first = await stageLocalPackages({ dir: brandRoot, env: npmEnv() });

    // What the runner receives: the staged tree ALONE. The package sources the
    // first hop packed are nowhere near it, so anything this hop tried to pack
    // again would fail rather than quietly re-packing.
    const snapshot = path.join(tmp, 'runner', 'brand');
    jetpack.copy(brandRoot, snapshot);
    await first.restore();
    jetpack.remove(path.join(tmp, 'packages'));

    const web = path.join(snapshot, 'targets', 'web');
    const staging = await stageLocalPackages({ dir: web, env: npmEnv() });

    assert.deepStrictEqual(staging.staged, ['@omega.js/liba', '@omega.js/libb']);
    assert.strictEqual(jetpack.exists(path.join(web, 'omega_modules', 'omega.js-liba-1.0.0.tgz')), 'file');
    assert.strictEqual(jetpack.exists(path.join(web, 'omega_modules', 'omega.js-libb-0.1.0.tgz')), 'file', 'the ROOT override travelled with the member');

    const member = read(path.join(web, 'package.json'));
    assert.strictEqual(member.dependencies['@omega.js/liba'], 'file:omega_modules/omega.js-liba-1.0.0.tgz');
    assert.strictEqual(member.overrides['@omega.js/libb'], 'file:omega_modules/omega.js-libb-0.1.0.tgz');

    const lock = read(path.join(web, 'package-lock.json'));
    assert.ok(lock, 'the member is its own install root now');
    assert.strictEqual(lock.packages['node_modules/@omega.js/liba'].resolved, 'file:omega_modules/omega.js-liba-1.0.0.tgz');
    assert.strictEqual(lock.packages['node_modules/@omega.js/libb'].resolved, 'file:omega_modules/omega.js-libb-0.1.0.tgz');

    await staging.restore();
    assert.strictEqual(read(path.join(web, 'package.json')).dependencies['@omega.js/liba'], 'file:../../omega_modules/omega.js-liba-1.0.0.tgz', 'the first hop\'s spelling is back');
    assert.strictEqual(jetpack.exists(path.join(web, 'omega_modules')), false, 'staging dir removed');
  });
});

// The registry holds newer releases than every lock below names, so a version npm picked itself shows
describe('pack-local: a backend goes up with the versions its brand locked', () => {
  test('nothing to pack: the lock names the brand\'s version, the registry is asked for nothing, and npm ci takes the folder', async (t) => {
    const registry = await openRegistry(t);
    const { brandRoot, dist } = buildUnlinked({ backend: { dep: '^1.0.0' } });
    writeLock(brandRoot, registry, { 'node_modules/dep': '1.0.0' });
    const env = npmEnv(registry, WAITS);

    await stageLocalPackages({ dir: dist, env });

    assert.deepStrictEqual(lockedIn(dist), { 'node_modules/dep': '1.0.0' });
    assert.deepStrictEqual(registry.requests, []);
    await assertInstalls(dist, env);
  });

  test('two targets on two versions: the backend gets its own, and the package that asks for the other keeps that one', async (t) => {
    const registry = await openRegistry(t);
    const { brandRoot, dist } = buildUnlinked({ app: { dep: '^1.0.0' }, backend: { asker: '^1.0.0', dep: '^2.0.0' } });
    writeLock(brandRoot, registry, { 'node_modules/asker': '1.0.0', 'node_modules/dep': '1.0.0', 'targets/backend/node_modules/dep': '2.0.0' });

    await stageLocalPackages({ dir: dist, env: npmEnv(registry, WAITS) });

    assert.deepStrictEqual(lockedIn(dist), { 'node_modules/asker': '1.0.0', 'node_modules/asker/node_modules/dep': '1.0.0', 'node_modules/dep': '2.0.0' });
  });

  test('the version a peer needs in the backend\'s own folder is at the top, and the brand root\'s goes under its asker', async (t) => {
    const registry = await openRegistry(t);
    const { brandRoot, dist } = buildUnlinked({ app: { dep: '^2.0.0' }, backend: { 'asker-two': '^1.0.0', plugin: '^1.0.0' } });
    writeLock(brandRoot, registry, {
      'node_modules/asker-two': '1.0.0',
      'node_modules/dep': '2.0.0',
      'targets/backend/node_modules/dep': { ...registry.lockEntry('dep', '1.0.0'), peer: true },
      'targets/backend/node_modules/plugin': '1.0.0',
    });

    await stageLocalPackages({ dir: dist, env: npmEnv(registry, WAITS) });

    assert.deepStrictEqual(lockedIn(dist), {
      'node_modules/asker-two': '1.0.0',
      'node_modules/asker-two/node_modules/dep': '2.0.0',
      'node_modules/dep': '1.0.0',
      'node_modules/plugin': '1.0.0',
    });
  });

  test('a package whose peer is not the version at the top goes under its asker with that peer, and npm ci takes the folder', async (t) => {
    const registry = await openRegistry(t);
    const { brandRoot, dist } = buildUnlinked({ app: { dep: '^1.0.0' }, backend: { dep: '^2.0.0', host: '^1.0.0' } });
    writeLock(brandRoot, registry, {
      'node_modules/dep': '1.0.0',
      'node_modules/host': '1.0.0',
      'node_modules/plugin': '1.0.0',
      'targets/backend/node_modules/dep': '2.0.0',
    });
    const env = npmEnv(registry, WAITS);

    await stageLocalPackages({ dir: dist, env });

    assert.deepStrictEqual(lockedIn(dist), {
      'node_modules/dep': '2.0.0',
      'node_modules/host': '1.0.0',
      'node_modules/host/node_modules/dep': '1.0.0',
      'node_modules/host/node_modules/plugin': '1.0.0',
    });
    await assertInstalls(dist, env);
  });

  test('a version npm had to change is told in one line with both versions, a package new to the lock is not, and the deploy goes on', async (t) => {
    const registry = await openRegistry(t);
    // A manifest edited by hand with no install after it: the lock's 1.0.0 does not fit its range
    const { brandRoot, dist } = buildUnlinked({ backend: { dep: '^2.0.0', extra: '^1.0.0' } });
    writeLock(brandRoot, registry, { 'node_modules/dep': '1.0.0' });
    const said = [];

    await stageLocalPackages({ dir: dist, env: npmEnv(registry, WAITS), log: (text) => said.push(stripVTControlCharacters(text)) });

    assert.deepStrictEqual(lockedIn(dist), { 'node_modules/dep': '2.1.0', 'node_modules/extra': '1.1.0' });
    const changed = said.flatMap((text) => text.split('\n')).filter((line) => ['dep', '1.0.0', '2.1.0'].every((word) => line.includes(word)));
    assert.strictEqual(changed.length, 1, said.join('\n'));
    assert.doesNotMatch(changed[0], /extra/);
  });

  test('a day-old release the brand locked stays, whatever the person\'s wait', async (t) => {
    const registry = await openRegistry(t);
    const { brandRoot, dist } = buildUnlinked({ backend: { extra: '^1.0.0' } });
    writeLock(brandRoot, registry, { 'node_modules/extra': '1.2.0' });

    await stageLocalPackages({ dir: dist, env: npmEnv(registry, WAITS) });

    assert.deepStrictEqual(lockedIn(dist), { 'node_modules/extra': '1.2.0' });
  });

  test('a dependency the brand\'s lock does not name is locked past the wait, and the rest stays', async (t) => {
    const registry = await openRegistry(t);
    const { brandRoot, dist } = buildUnlinked({ backend: { dep: '^1.0.0', extra: '^1.0.0' } });
    writeLock(brandRoot, registry, { 'node_modules/dep': '1.0.0' });

    await stageLocalPackages({ dir: dist, env: npmEnv(registry, WAITS) });

    assert.deepStrictEqual(lockedIn(dist), { 'node_modules/dep': '1.0.0', 'node_modules/extra': '1.1.0' });
  });

  test('a backend used alone is locked from its own root, its dev dependencies left out', async (t) => {
    const registry = await openRegistry(t);
    const { root, dist } = buildAlone({ dependencies: { dep: '^1.0.0' }, devDependencies: { extra: '^1.0.0' } });
    writeLock(root, registry, { 'node_modules/dep': '1.0.0', 'node_modules/extra': '1.0.0' });

    await stageLocalPackages({ dir: dist, env: npmEnv(registry, WAITS) });

    assert.deepStrictEqual(lockedIn(dist), { 'node_modules/dep': '1.0.0' });
  });

  test('a backend used alone keeps its own lock under a parent whose workspaces do not hold it', async (t) => {
    const registry = await openRegistry(t);
    const parent = mkTmp('omega-pack-local-');
    writeManifest(parent, { name: 'parent', private: true, workspaces: ['packages/*'] });
    const { root, dist } = buildAlone({ dependencies: { dep: '^1.0.0' } }, path.join(parent, 'projects'));
    writeLock(root, registry, { 'node_modules/dep': '1.0.0' });

    await stageLocalPackages({ dir: dist, env: npmEnv(registry, WAITS) });

    assert.deepStrictEqual(lockedIn(dist), { 'node_modules/dep': '1.0.0' });
  });

  test('the overrides of a backend used alone go up with it', async (t) => {
    const registry = await openRegistry(t);
    const { root, dist } = buildAlone({ dependencies: { asker: '^1.0.0' }, overrides: { dep: '2.0.0' } });
    writeLock(root, registry, { 'node_modules/asker': '1.0.0', 'node_modules/dep': '2.0.0' });

    await stageLocalPackages({ dir: dist, env: npmEnv(registry, WAITS) });

    assert.deepStrictEqual(read(path.join(dist, 'package.json')).overrides, { dep: '2.0.0' });
    assert.deepStrictEqual(lockedIn(dist), { 'node_modules/asker': '1.0.0', 'node_modules/dep': '2.0.0' });
  });

  test('the brand root\'s overrides go up too, and hold a version its asker\'s range refuses', async (t) => {
    const registry = await openRegistry(t);
    const { brandRoot, dist } = buildUnlinked({ backend: { asker: '^1.0.0' }, overrides: { dep: '2.0.0' } });
    writeLock(brandRoot, registry, { 'node_modules/asker': '1.0.0', 'node_modules/dep': '2.0.0' });
    const before = filesOf(dist);

    const staging = await stageLocalPackages({ dir: dist, env: npmEnv(registry, WAITS) });

    assert.deepStrictEqual(read(path.join(dist, 'package.json')).overrides, { dep: '2.0.0' });
    assert.deepStrictEqual(lockedIn(dist), { 'node_modules/asker': '1.0.0', 'node_modules/dep': '2.0.0' });

    await staging.restore();
    assert.deepStrictEqual(filesOf(dist), before, 'the manifest as it was, and no lock');
  });

  // npm refuses an override of a package the folder itself asks for in another way
  test('a dependency of the backend\'s own that the brand overrides goes up spelled as the override, and npm ci takes the folder', async (t) => {
    const registry = await openRegistry(t);
    const { brandRoot, dist } = buildUnlinked({ backend: { dep: '^2.0.0' }, overrides: { dep: '1.0.0' } });
    writeLock(brandRoot, registry, { 'node_modules/dep': '1.0.0' });
    const env = npmEnv(registry, WAITS);

    await stageLocalPackages({ dir: dist, env });

    assert.deepStrictEqual(read(path.join(dist, 'package.json')).dependencies, { dep: '1.0.0' });
    assert.deepStrictEqual(lockedIn(dist), { 'node_modules/dep': '1.0.0' });
    await assertInstalls(dist, env);
  });

  test('a linked brand keeps the version its own lock names, with each linked package its tarball, and gets that lock back', async (t) => {
    const registry = await openRegistry(t);
    const { brandRoot, member } = buildLocked(mkTmp('omega-pack-local-'), registry);
    const before = [filesOf(brandRoot), filesOf(member)];
    const said = [];

    const staging = await stageLocalPackages({ dir: brandRoot, env: npmEnv(registry, WAITS), log: (text) => said.push(stripVTControlCharacters(text)) });

    assert.deepStrictEqual(said.filter((line) => line.includes('⚠')), [], 'no version changed, so none is told');
    const { packages } = read(path.join(brandRoot, 'package-lock.json'));
    assert.strictEqual(packages['node_modules/dep'].version, '1.0.0');
    assert.strictEqual(packages['node_modules/@omega.js/liba'].resolved, 'file:omega_modules/omega.js-liba-1.0.0.tgz');
    assert.strictEqual(packages['node_modules/@omega.js/libb'].resolved, 'file:omega_modules/omega.js-libb-0.1.0.tgz');
    const outside = Object.entries(packages).filter(([place, { resolved = '' }]) => place.startsWith('../') || resolved.startsWith('../'));
    assert.deepStrictEqual(outside, [], 'no link into the checkout is left');

    await staging.restore();
    assert.deepStrictEqual([filesOf(brandRoot), filesOf(member)], before, 'every manifest and the lock are back as they were');
  });

  // The lock is from before the brand was linked, so the packed omega is at another version too
  test('a linked brand whose manifests were edited with no install after it is told each registry version that changed, a dev dependency\'s too, in one line', async (t) => {
    const registry = await openRegistry(t);
    const { brandRoot, member } = buildBrand(mkTmp('omega-pack-local-'), { own: { dep: '^1.0.0' } });
    const ask = (dir, block, spec) => {
      const manifest = read(path.join(dir, 'package.json'));
      writeManifest(dir, { ...manifest, [block]: { ...manifest[block], ...spec } });
    };
    ask(brandRoot, 'devDependencies', { extra: '1.0.0' });
    writeLock(brandRoot, registry, {
      'node_modules/@omega.js/liba': { version: '0.9.0', resolved: 'https://registry.npmjs.org/@omega.js/liba/-/liba-0.9.0.tgz' },
      'node_modules/dep': '1.0.0',
      'node_modules/extra': '1.0.0',
    });
    ask(brandRoot, 'devDependencies', { extra: '1.1.0' });
    ask(member, 'dependencies', { dep: '^2.0.0' });
    const said = [];

    await stageLocalPackages({ dir: brandRoot, env: npmEnv(registry, WAITS), log: (text) => said.push(stripVTControlCharacters(text)) });

    const told = said.filter((line) => line.includes('⚠'));
    assert.strictEqual(told.length, 1, said.join('\n'));
    for (const move of [/\bdep 1\.0\.0\b.+\b2\.1\.0\b/, /\bextra 1\.0\.0\b.+\b1\.1\.0\b/]) assert.match(told[0], move);
    assert.doesNotMatch(told[0], /@omega\.js/);
  });

  test('on the runner the packed brand\'s backend gets each version the runner\'s lock names, with no registry to ask', async (t) => {
    const registry = await openRegistry(t);
    const tmp = mkTmp('omega-pack-local-');
    const { brandRoot } = buildLocked(tmp, registry);
    await stageLocalPackages({ dir: brandRoot, env: npmEnv(registry, WAITS) });

    // The packed brand alone, then the backend's stage: its manifest one folder deeper, and no lock
    const backend = path.join(tmp, 'runner', 'brand', 'targets', 'backend');
    const dist = path.join(backend, 'dist');
    jetpack.copy(brandRoot, path.join(tmp, 'runner', 'brand'));
    jetpack.remove(path.join(tmp, 'packages'));
    const { dependencies } = read(path.join(backend, 'package.json'));
    writeManifest(dist, {
      name: 'brand-backend-functions',
      version: '0.0.1',
      private: true,
      dependencies: Object.fromEntries(Object.entries(dependencies).map(([name, spec]) => [name, spec.replace('file:', 'file:../')])),
    });
    await registry.close();

    await stageLocalPackages({ dir: dist, env: npmEnv(registry, `${WAITS}fetch-retries=0\n`) });

    assert.deepStrictEqual(lockedIn(dist), {
      'node_modules/@omega.js/liba': '1.0.0',
      'node_modules/@omega.js/libb': '0.1.0',
      'node_modules/dep': '1.0.0',
      'node_modules/extra': '1.1.0',
    });
  });

  test('a range no release satisfies stops the deploy naming it, with the folder back as it was', async (t) => {
    const registry = await openRegistry(t);
    const { brandRoot, dist } = buildUnlinked({ backend: { dep: '^9.0.0' }, overrides: { extra: '1.0.0' } });
    writeLock(brandRoot, registry, { 'node_modules/dep': '1.0.0' });
    const before = filesOf(dist);

    await assert.rejects(stageLocalPackages({ dir: dist, env: npmEnv(registry, WAITS) }), { message: /\bdep@\^9\.0\.0/ });

    assert.deepStrictEqual(filesOf(dist), before);
  });
});
