// Unit tests for src/local.js ensureFreshLocalDist/freshnessBoot, the local-dist
// freshness guard: heal a stale linked dist at CLI boot, and STOP on a monorepo link
// whose watch is running, because that watch owns the build.
//
// Real-execution only (no mocks): every scenario runs against a scratch package on
// disk, and the rebuild path spawns the fixture's REAL `npm run prepare`, offline.
// Staleness is driven with explicit utimes, never sleeps.

const assert = require('node:assert/strict');
const { describe, test, mkTmp, run, start, alive, pidIn, applyEnv, ownEnv, captureConsole, describeRun, escapeRegex, SPAWN_TIMEOUT } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const jetpack = require('fs-jetpack');
const { spawn, spawnSync } = require('node:child_process');
const local = require('../../../src/local');

const PKG_NAME = '@scratch/pkg';

// CI may set the guard's env seams for OTHER harnesses, so both are cleared
// once for this file's whole process.
applyEnv(['OMEGA_SKIP_FRESHNESS', 'OMEGA_FRESH_REEXEC']);

/** Set every file and directory under dir (inclusive) to the given epoch seconds. */
function setTreeTimes(dir, seconds) {
  const when = new Date(seconds * 1000);
  const stack = [dir];
  while (stack.length > 0) {
    const current = stack.pop();
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const abs = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(abs);
      } else {
        fs.utimesSync(abs, when, when);
      }
    }
    fs.utimesSync(current, when, when);
  }
}

/**
 * Write a buildable scratch package: src/, dist/ (unless withDist=false), and
 * a REAL prepare script (node build.js — copies src→dist, appends a line to
 * builds.log and writes a dist/vendor/built.txt sentinel, modelling the vendor
 * hook's post-copy write) unless withPrepare=false.
 * @param {object} [options.manifest] - Extra package.json fields (e.g. omega.vendorAssets).
 * @param {number} [options.buildMs] - Make the build take this long (concurrency probes).
 * @param {number} [options.holdPurgeMs] - Hold the build WITH dist purged for this
 *   long, writing purged.marker first — the window a sibling process requires
 *   into. Zero (default) purges and recopies back to back.
 */
function makePkg(dir, options = {}) {
  const { withPrepare = true, withDist = true, manifest = {}, buildMs = 0, holdPurgeMs = 0 } = options;

  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'src', 'index.js'), 'module.exports = 1;\n');
  fs.writeFileSync(path.join(dir, 'package.json'), `${JSON.stringify({
    name: PKG_NAME,
    version: '0.0.0',
    scripts: withPrepare ? { prepare: 'node build.js' } : {},
    ...manifest,
  }, null, 2)}\n`);
  fs.writeFileSync(path.join(dir, 'build.js'), [
    "const fs = require('fs');",
    "const path = require('path');",
    "const dist = path.join(__dirname, 'dist');",
    `Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${buildMs});`,
    "fs.appendFileSync(path.join(__dirname, 'builds.log'), process.pid + '\\n');",
    'fs.rmSync(dist, { recursive: true, force: true });',
    ...(holdPurgeMs > 0 ? [
      "fs.writeFileSync(path.join(__dirname, 'purged.marker'), String(Date.now()));",
      `Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${holdPurgeMs});`,
    ] : []),
    "fs.cpSync(path.join(__dirname, 'src'), dist, { recursive: true });",
    "fs.mkdirSync(path.join(dist, 'vendor'), { recursive: true });",
    "fs.writeFileSync(path.join(dist, 'vendor', 'built.txt'), String(Date.now()));",
    '',
  ].join('\n'));
  if (withDist) {
    fs.mkdirSync(path.join(dir, 'dist'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'dist', 'index.js'), 'module.exports = 1;\n');
  }
}

/** The scratch prepare's sentinel — written where the vendor hook writes. */
function builtSentinel(pkgDir) {
  return path.join(pkgDir, 'dist', 'vendor', 'built.txt');
}

/** How many times the scratch prepare ran. */
function buildCount(pkgDir) {
  try {
    return fs.readFileSync(path.join(pkgDir, 'builds.log'), 'utf8').trim().split('\n').length;
  } catch (e) {
    return 0;
  }
}

/** Write the monorepo watch lock, owned by pid (default: this live process). */
function writeWatchLock(root, pid = process.pid) {
  fs.mkdirSync(path.join(root, '.omega'), { recursive: true });
  fs.writeFileSync(path.join(root, '.omega', 'dev-watch.lock'), JSON.stringify({ pid }));
}

/** Consumer dir whose node_modules/@scratch/pkg SYMLINKS to pkgDir (a local link). */
function makeConsumer(dir, pkgDir) {
  fs.mkdirSync(path.join(dir, 'node_modules', '@scratch'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), `${JSON.stringify({ name: 'consumer', version: '0.0.0' })}\n`);
  fs.symlinkSync(pkgDir, path.join(dir, 'node_modules', '@scratch', 'pkg'), 'dir');
}

/** A buildable scratch package under a chosen name, optionally with @omega.js deps. */
function makeOmegaPkg(dir, name, dependencies, devDependencies) {
  const manifest = { name };
  if (dependencies) {
    manifest.dependencies = dependencies;
  }
  if (devDependencies) {
    manifest.devDependencies = devDependencies;
  }
  makePkg(dir, { manifest });
}

/** Symlink pkgDir into dir's node_modules under its package name (a local link). */
function linkPkg(dir, name, pkgDir) {
  const target = path.join(dir, 'node_modules', name);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.symlinkSync(pkgDir, target, 'dir');
}

/** A consumer dir with nothing linked yet (linkPkg adds the links). */
function makeConsumerRoot(dir) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), `${JSON.stringify({ name: 'consumer', version: '0.0.0' })}\n`);
}

/** Fake monorepo root recognized by isMonorepoRoot, with a devkit src to age. */
function makeFakeMonorepo(root) {
  fs.mkdirSync(path.join(root, 'packages', 'devkit', 'src'), { recursive: true });
  fs.writeFileSync(path.join(root, 'package.json'), `${JSON.stringify({ name: 'omega', version: '0.0.0' })}\n`);
  fs.writeFileSync(path.join(root, 'packages', 'devkit', 'package.json'), `${JSON.stringify({ name: '@omega.js/devkit', version: '0.0.0' })}\n`);
  fs.writeFileSync(path.join(root, 'packages', 'devkit', 'src', 'index.js'), 'module.exports = 1;\n');
}

// ---- declared vendorAssets: the exemption is not a free pass

// @omega.js-scoped like the real declarations — the staleness loop skips
// foreign scopes outright (their short name can't map to packages/<name>)
const ASSET_SOURCE = '@omega.js/web';

/** The fake monorepo's asset-source package — where a vendorAssets `from` resolves. */
function sourcePkgDir(root) {
  return path.join(root, 'packages', 'web');
}

/** Write an asset (with its dirs) in the source package a vendorAssets entry names. */
function writeSourceAsset(root, relative) {
  jetpack.write(path.join(sourcePkgDir(root), relative), 'source\n');
  fs.writeFileSync(path.join(sourcePkgDir(root), 'package.json'), `${JSON.stringify({ name: ASSET_SOURCE, version: '0.0.0' })}\n`);
}

/** Write the vendored dist copy (with its dirs) the vendor hook would have made. */
function writeVendoredCopy(pkgDir, relative) {
  jetpack.write(path.join(pkgDir, 'dist', relative), 'vendored\n');
}

// ---- the boot walk: the host AND its @omega.js/* runtime deps

const HOST_NAME = '@omega.js/scratch-host';
const DEP_NAME = '@omega.js/scratch-dep';
const GRANDDEP_NAME = '@omega.js/scratch-granddep';
const DEVDEP_NAME = '@omega.js/scratch-devdep';

/**
 * The wired CLI written in consumer and booted with `args`, as the kit's `run` and `start` take it: the
 * `bootCli` call each framework makes, then the "command", which prints whether it ran under the re-exec guard.
 */
function wiredCli(consumer, packageName, args = []) {
  const cliPath = path.join(consumer, 'cli.js');
  fs.writeFileSync(cliPath, [
    `const { bootCli } = require(${JSON.stringify(path.join(__dirname, '..', '..', '..', 'src', 'cli-boot.js'))});`,
    '(async () => {',
    `await bootCli({ packageName: ${JSON.stringify(packageName)}, booleans: [], multiples: [], fromDir: __dirname });`,
    "console.log('CLI_RAN reexec=' + (process.env.OMEGA_FRESH_REEXEC || '0'));",
    '})();',
  ].join('\n'));

  const env = Object.assign({}, process.env);
  delete env.OMEGA_SKIP_FRESHNESS;
  delete env.OMEGA_FRESH_REEXEC;
  return [process.execPath, [cliPath, ...args], { cwd: consumer, env }];
}

/** Write and run the wired CLI in consumer. */
const runWiredCli = (consumer, packageName, args) => run(...wiredCli(consumer, packageName, args));

// ---- the fan-out sweep: ONE check pass, before any lane spawns

const HOST_B_NAME = '@omega.js/scratch-host-b';

/** Two lane hosts sharing one dep, each linked into its own target dir. */
function makeFanOut(scratch) {
  const hostA = path.join(scratch, 'host-a');
  const hostB = path.join(scratch, 'host-b');
  const depDir = path.join(scratch, 'dep');
  const targetA = path.join(scratch, 'target-a');
  const targetB = path.join(scratch, 'target-b');

  makeOmegaPkg(hostA, HOST_NAME, { [DEP_NAME]: '*' });
  makeOmegaPkg(hostB, HOST_B_NAME, { [DEP_NAME]: '*' });
  makeOmegaPkg(depDir, DEP_NAME);
  linkPkg(hostA, DEP_NAME, depDir);
  linkPkg(hostB, DEP_NAME, depDir);
  makeConsumerRoot(targetA);
  linkPkg(targetA, HOST_NAME, hostA);
  makeConsumerRoot(targetB);
  linkPkg(targetB, HOST_B_NAME, hostB);

  return {
    depDir,
    hosts: [{ packageName: HOST_NAME, fromDir: targetA }, { packageName: HOST_B_NAME, fromDir: targetB }],
  };
}

/** Run fn with the case <t>'s console.error captured; returns the joined output. */
async function captureError(t, fn) {
  const lines = captureConsole(t, ['error']);
  await fn();
  return lines.join('\n');
}

// ---- the fan-out race the sweep closes

/**
 * A lane entry point shaped like a framework bin: the dispatcher hop
 * (`require('../dist/…')`, the require that died mid-purge) then the CLI's own
 * freshness boot.
 */
function writeLaneBin(pkgDir, consumer) {
  const binDir = path.join(pkgDir, 'bin');
  fs.mkdirSync(binDir, { recursive: true });
  const binPath = path.join(binDir, 'lane.js');
  fs.writeFileSync(binPath, [
    "require('../dist/index.js');",
    `const local = require(${JSON.stringify(require.resolve('../../../src/local'))});`,
    '(async () => {',
    `await local.freshnessBoot({ packageName: ${JSON.stringify(PKG_NAME)}, fromDir: ${JSON.stringify(consumer)} });`,
    "console.log('LANE_OK');",
    '})();',
  ].join('\n'));
  return binPath;
}

/** Spawn a lane, resolving to its exit status and streams. */
async function runLane(binPath, consumer) {
  const env = Object.assign({}, process.env);
  delete env.OMEGA_SKIP_FRESHNESS;
  delete env.OMEGA_FRESH_REEXEC;
  const lane = start(process.execPath, [binPath], { cwd: consumer, env });
  return { ...(await lane.done), stdout: lane.stdout(), stderr: lane.stderr() };
}

// How long the fixture build may take to reach its purged window.
const PURGE_TIMEOUT = 20000;

/** Wait, in case <t>, for the build to reach its purged window. */
function awaitPurged(t, pkgDir) {
  const marker = path.join(pkgDir, 'purged.marker');
  return t.waitFor(() => assert.ok(fs.existsSync(marker), 'the fixture build never reached its purged window'), { timeout: PURGE_TIMEOUT });
}

/** A stale local checkout with a lane bin, linked into one consumer. */
function stageLanes() {
  const scratch = mkTmp('omega-freshness-');
  const pkgDir = path.join(scratch, 'pkg');
  const consumer = path.join(scratch, 'consumer');
  makePkg(pkgDir, { holdPurgeMs: 3000 }); // the purge window, held open
  makeConsumer(consumer, pkgDir);
  const binPath = writeLaneBin(pkgDir, consumer);
  setTreeTimes(path.join(pkgDir, 'dist'), 1000);
  setTreeTimes(path.join(pkgDir, 'src'), 2000); // stale at boot
  return { pkgDir, consumer, binPath };
}

describe('local-freshness', () => {
  // ---- vendorable-list parity pin
  test('FRESHNESS_VENDORABLES matches tools/vendor.js VENDORABLE_PACKAGES (the SSOT)', () => {
    assert.deepStrictEqual(local.FRESHNESS_VENDORABLES, require('../../../tools/vendor').VENDORABLE_PACKAGES);
  });

  // ---- env seams
  test('OMEGA_SKIP_FRESHNESS short-circuits to skipped', async () => {
    const result = await local.ensureFreshLocalDist({ packageName: PKG_NAME, fromDir: mkTmp('omega-freshness-'), env: ownEnv({ OMEGA_SKIP_FRESHNESS: '1' }) });
    assert.strictEqual(result.status, 'skipped');
  });

  test('OMEGA_FRESH_REEXEC short-circuits to reexec-guard', async () => {
    const result = await local.ensureFreshLocalDist({ packageName: PKG_NAME, fromDir: mkTmp('omega-freshness-'), env: ownEnv({ OMEGA_FRESH_REEXEC: '1' }) });
    assert.strictEqual(result.status, 'reexec-guard');
  });

  // ---- resolution shapes
  test('a real registry install (realpath inside node_modules) is skipped', async () => {
    const scratch = mkTmp('omega-freshness-');
    const consumer = path.join(scratch, 'consumer');
    const installed = path.join(consumer, 'node_modules', '@scratch', 'pkg');
    fs.mkdirSync(consumer, { recursive: true });
    fs.writeFileSync(path.join(consumer, 'package.json'), `${JSON.stringify({ name: 'consumer', version: '0.0.0' })}\n`);
    makePkg(installed); // a REAL directory under node_modules, src+prepare and all

    const result = await local.ensureFreshLocalDist({ packageName: PKG_NAME, fromDir: consumer });
    assert.strictEqual(result.status, 'registry');
  });

  test('an unresolvable package (bootstrap dir) is skipped as registry', async () => {
    assert.strictEqual((await local.ensureFreshLocalDist({ packageName: PKG_NAME, fromDir: mkTmp('omega-freshness-') })).status, 'registry');
  });

  test('a linked package without src or prepare is not-buildable', async () => {
    const scratch = mkTmp('omega-freshness-');
    const pkgDir = path.join(scratch, 'pkg');
    const consumer = path.join(scratch, 'consumer');
    makePkg(pkgDir, { withPrepare: false });
    makeConsumer(consumer, pkgDir);

    const result = await local.ensureFreshLocalDist({ packageName: PKG_NAME, fromDir: consumer });
    assert.strictEqual(result.status, 'not-buildable');
    assert.strictEqual(result.dir, pkgDir);
  });

  // ---- staleness
  test('dist newer than src is fresh, no rebuild', async () => {
    const scratch = mkTmp('omega-freshness-');
    const pkgDir = path.join(scratch, 'pkg');
    const consumer = path.join(scratch, 'consumer');
    makePkg(pkgDir);
    makeConsumer(consumer, pkgDir);
    setTreeTimes(path.join(pkgDir, 'src'), 1000);
    setTreeTimes(path.join(pkgDir, 'dist'), 2000);

    const result = await local.ensureFreshLocalDist({ packageName: PKG_NAME, fromDir: consumer });
    assert.strictEqual(result.status, 'fresh');
    assert.strictEqual(fs.existsSync(builtSentinel(pkgDir)), false);
  });

  test('src newer than dist triggers a real prepare and reports rebuilt', async () => {
    const scratch = mkTmp('omega-freshness-');
    const pkgDir = path.join(scratch, 'pkg');
    const consumer = path.join(scratch, 'consumer');
    makePkg(pkgDir);
    makeConsumer(consumer, pkgDir);
    setTreeTimes(path.join(pkgDir, 'dist'), 1000);
    setTreeTimes(path.join(pkgDir, 'src'), 2000);

    const result = await local.ensureFreshLocalDist({ packageName: PKG_NAME, fromDir: consumer });
    assert.strictEqual(result.status, 'rebuilt');
    assert.strictEqual(fs.existsSync(builtSentinel(pkgDir)), true);
  });

  test('a missing dist is stale and rebuilds', async () => {
    const scratch = mkTmp('omega-freshness-');
    const pkgDir = path.join(scratch, 'pkg');
    const consumer = path.join(scratch, 'consumer');
    makePkg(pkgDir, { withDist: false });
    makeConsumer(consumer, pkgDir);

    const result = await local.ensureFreshLocalDist({ packageName: PKG_NAME, fromDir: consumer });
    assert.strictEqual(result.status, 'rebuilt');
    assert.strictEqual(fs.existsSync(builtSentinel(pkgDir)), true);
  });

  test('a stale vendored copy (monorepo package) is stale even with a fresh own-src dist', async () => {
    const scratch = mkTmp('omega-freshness-');
    const root = path.join(scratch, 'monorepo');
    const pkgDir = path.join(root, 'packages', 'pkg');
    const consumer = path.join(scratch, 'consumer');
    makeFakeMonorepo(root);
    makePkg(pkgDir);
    makeConsumer(consumer, pkgDir);
    fs.mkdirSync(path.join(pkgDir, 'dist', 'vendor', 'devkit'), { recursive: true });
    fs.writeFileSync(path.join(pkgDir, 'dist', 'vendor', 'devkit', 'index.js'), 'module.exports = 1;\n');
    setTreeTimes(path.join(pkgDir, 'src'), 1000);
    setTreeTimes(path.join(pkgDir, 'dist'), 2000); // own dist fresh
    setTreeTimes(path.join(pkgDir, 'dist', 'vendor', 'devkit'), 1500);
    setTreeTimes(path.join(root, 'packages', 'devkit', 'src'), 2500); // devkit edited after the vendor copy
    writeWatchLock(root);

    // A monorepo link under a live watch: detected, reported, and left alone
    const result = await local.ensureFreshLocalDist({ packageName: PKG_NAME, fromDir: consumer });
    assert.strictEqual(result.status, 'stale-linked');
    assert.strictEqual(result.reason, 'dist/vendor/devkit is older than packages/devkit/src');
    assert.strictEqual(fs.existsSync(builtSentinel(pkgDir)), false);
  });

  // ---- per-file evidence (the whole-tree mtime compare could be fooled)
  test('a newer vendor write inside dist no longer masks a src file dist never got', async () => {
    const scratch = mkTmp('omega-freshness-');
    const pkgDir = path.join(scratch, 'pkg');
    const consumer = path.join(scratch, 'consumer');
    makePkg(pkgDir);
    makeConsumer(consumer, pkgDir);
    // A new src file that never reached dist, and a vendor hook write landing in
    // dist AFTER it: the newest dist mtime out-runs the newest src mtime, so a
    // whole-tree compare would read FRESH.
    fs.writeFileSync(path.join(pkgDir, 'src', 'new.js'), 'module.exports = 2;\n');
    fs.mkdirSync(path.join(pkgDir, 'dist', 'vendor', 'devkit'), { recursive: true });
    fs.writeFileSync(path.join(pkgDir, 'dist', 'vendor', 'devkit', 'index.js'), 'module.exports = 1;\n');
    setTreeTimes(path.join(pkgDir, 'src'), 2000);
    setTreeTimes(path.join(pkgDir, 'dist'), 2000);
    setTreeTimes(path.join(pkgDir, 'dist', 'vendor', 'devkit'), 3000);

    const result = await local.ensureFreshLocalDist({ packageName: PKG_NAME, fromDir: consumer });
    assert.strictEqual(result.status, 'rebuilt');
    assert.strictEqual(fs.existsSync(path.join(pkgDir, 'dist', 'new.js')), true);
  });

  test('a src file missing its dist counterpart is stale regardless of mtimes', async () => {
    const scratch = mkTmp('omega-freshness-');
    const pkgDir = path.join(scratch, 'pkg');
    const consumer = path.join(scratch, 'consumer');
    makePkg(pkgDir);
    makeConsumer(consumer, pkgDir);
    fs.mkdirSync(path.join(pkgDir, 'src', 'commands'), { recursive: true });
    fs.writeFileSync(path.join(pkgDir, 'src', 'commands', 'setup.js'), 'module.exports = 3;\n');
    setTreeTimes(path.join(pkgDir, 'src'), 1000);
    setTreeTimes(path.join(pkgDir, 'dist'), 5000); // every existing dist file is newer

    const result = await local.ensureFreshLocalDist({ packageName: PKG_NAME, fromDir: consumer });
    assert.strictEqual(result.status, 'rebuilt');
    assert.strictEqual(fs.existsSync(path.join(pkgDir, 'dist', 'commands', 'setup.js')), true);
  });

  test('a dist leftover from a deleted src file is stale', async () => {
    const scratch = mkTmp('omega-freshness-');
    const pkgDir = path.join(scratch, 'pkg');
    const consumer = path.join(scratch, 'consumer');
    makePkg(pkgDir);
    makeConsumer(consumer, pkgDir);
    fs.writeFileSync(path.join(pkgDir, 'dist', 'removed.js'), 'module.exports = 4;\n'); // src copy deleted
    setTreeTimes(path.join(pkgDir, 'src'), 1000);
    setTreeTimes(path.join(pkgDir, 'dist'), 2000);

    const result = await local.ensureFreshLocalDist({ packageName: PKG_NAME, fromDir: consumer });
    assert.strictEqual(result.status, 'rebuilt');
    assert.strictEqual(fs.existsSync(path.join(pkgDir, 'dist', 'removed.js')), false);
  });

  test('runtime-mutable state under dist/test/fixtures/ is never an orphan', async () => {
    const scratch = mkTmp('omega-freshness-');
    const pkgDir = path.join(scratch, 'pkg');
    const consumer = path.join(scratch, 'consumer');
    makePkg(pkgDir);
    makeConsumer(consumer, pkgDir);
    // What a backend self-test run seeds into its fixture project: gitignored
    // files with no src counterpart, still there after a crashed run.
    const seeded = path.join(pkgDir, 'dist', 'test', 'fixtures', 'firebase-project', 'firestore.rules');
    jetpack.write(seeded, "rules_version = '2';\n");
    setTreeTimes(path.join(pkgDir, 'src'), 1000);
    setTreeTimes(path.join(pkgDir, 'dist'), 2000);

    const result = await local.ensureFreshLocalDist({ packageName: PKG_NAME, fromDir: consumer });
    assert.strictEqual(result.status, 'fresh');
    assert.strictEqual(fs.existsSync(seeded), true);
  });

  test('the fixture-state exemption is narrow: an extra dist/test/ file outside fixtures is stale', async () => {
    const scratch = mkTmp('omega-freshness-');
    const pkgDir = path.join(scratch, 'pkg');
    const consumer = path.join(scratch, 'consumer');
    makePkg(pkgDir);
    makeConsumer(consumer, pkgDir);
    const leftover = path.join(pkgDir, 'dist', 'test', 'runner.js');
    jetpack.write(leftover, 'module.exports = 5;\n'); // src copy deleted
    setTreeTimes(path.join(pkgDir, 'src'), 1000);
    setTreeTimes(path.join(pkgDir, 'dist'), 2000);

    const result = await local.ensureFreshLocalDist({ packageName: PKG_NAME, fromDir: consumer });
    assert.strictEqual(result.status, 'rebuilt');
    assert.strictEqual(fs.existsSync(leftover), false);
  });

  test('the extras prepare generates (vendor, declared assets) stay fresh', async () => {
    const scratch = mkTmp('omega-freshness-');
    const pkgDir = path.join(scratch, 'pkg');
    const consumer = path.join(scratch, 'consumer');
    makePkg(pkgDir, {
      manifest: { omega: { vendorAssets: [{ package: '@scratch/other', from: 'themes', to: 'assets/themes' }] } },
    });
    makeConsumer(consumer, pkgDir);
    for (const extra of ['vendor/devkit/logger.js', 'assets/themes/classy/theme.scss']) {
      jetpack.write(path.join(pkgDir, 'dist', extra), 'generated\n');
    }
    setTreeTimes(path.join(pkgDir, 'src'), 1000);
    setTreeTimes(path.join(pkgDir, 'dist'), 2000);

    const result = await local.ensureFreshLocalDist({ packageName: PKG_NAME, fromDir: consumer });
    assert.strictEqual(result.status, 'fresh');
    assert.strictEqual(fs.existsSync(builtSentinel(pkgDir)), false);
  });

  test('a dist/docs or dist/package.json leftover is stale: nothing generates them in dist', async () => {
    const scratch = mkTmp('omega-freshness-');
    const pkgDir = path.join(scratch, 'pkg');
    const consumer = path.join(scratch, 'consumer');
    makePkg(pkgDir);
    makeConsumer(consumer, pkgDir);
    // vendor-docs writes the package ROOT docs/ and prepare-package rewrites the
    // ROOT package.json — a copy inside dist is a leftover like any other
    for (const leftover of ['docs/index.md', 'package.json']) {
      jetpack.write(path.join(pkgDir, 'dist', leftover), 'left over\n');
    }
    setTreeTimes(path.join(pkgDir, 'src'), 1000);
    setTreeTimes(path.join(pkgDir, 'dist'), 2000);

    const result = await local.ensureFreshLocalDist({ packageName: PKG_NAME, fromDir: consumer });
    assert.strictEqual(result.status, 'rebuilt');
    assert.strictEqual(fs.existsSync(path.join(pkgDir, 'dist', 'package.json')), false);
    assert.strictEqual(fs.existsSync(path.join(pkgDir, 'dist', 'docs')), false);
  });

  test('a vendorAssets source newer than its vendored dist copy is stale', async () => {
    const scratch = mkTmp('omega-freshness-');
    const root = path.join(scratch, 'monorepo');
    const pkgDir = path.join(root, 'packages', 'pkg');
    const consumer = path.join(scratch, 'consumer');
    makeFakeMonorepo(root);
    makePkg(pkgDir, {
      manifest: { omega: { vendorAssets: [{ package: ASSET_SOURCE, from: 'themes', to: 'assets/themes' }] } },
    });
    makeConsumer(consumer, pkgDir);
    writeVendoredCopy(pkgDir, 'assets/themes/classy/theme.scss');
    writeSourceAsset(root, 'themes/classy/theme.scss');
    setTreeTimes(path.join(pkgDir, 'src'), 1000);
    setTreeTimes(path.join(pkgDir, 'dist'), 2000); // own dist fresh, copy and all
    setTreeTimes(sourcePkgDir(root), 3000); // the theme edited after the copy
    writeWatchLock(root);

    const result = await local.ensureFreshLocalDist({ packageName: PKG_NAME, fromDir: consumer });
    assert.strictEqual(result.status, 'stale-linked'); // a monorepo link under a live watch: reported, never built here
    assert.strictEqual(result.reason, `dist/assets/themes is older than ${ASSET_SOURCE}'s themes`);
    assert.strictEqual(fs.existsSync(builtSentinel(pkgDir)), false);
  });

  test('a vendorAssets source older than its vendored dist copy is fresh', async () => {
    const scratch = mkTmp('omega-freshness-');
    const root = path.join(scratch, 'monorepo');
    const pkgDir = path.join(root, 'packages', 'pkg');
    const consumer = path.join(scratch, 'consumer');
    makeFakeMonorepo(root);
    makePkg(pkgDir, {
      manifest: { omega: { vendorAssets: [{ package: ASSET_SOURCE, from: 'themes', to: 'assets/themes' }] } },
    });
    makeConsumer(consumer, pkgDir);
    writeVendoredCopy(pkgDir, 'assets/themes/classy/theme.scss');
    writeSourceAsset(root, 'themes/classy/theme.scss');
    setTreeTimes(path.join(pkgDir, 'src'), 1000);
    setTreeTimes(path.join(pkgDir, 'dist'), 3000); // vendored after the source
    setTreeTimes(sourcePkgDir(root), 2000);

    const result = await local.ensureFreshLocalDist({ packageName: PKG_NAME, fromDir: consumer });
    assert.strictEqual(result.status, 'fresh');
    assert.strictEqual(fs.existsSync(builtSentinel(pkgDir)), false);
  });

  test('a single-FILE vendorAssets entry compares that file, not a tree', async () => {
    const scratch = mkTmp('omega-freshness-');
    const root = path.join(scratch, 'monorepo');
    const pkgDir = path.join(root, 'packages', 'pkg');
    const consumer = path.join(scratch, 'consumer');
    makeFakeMonorepo(root);
    makePkg(pkgDir, {
      manifest: {
        omega: {
          vendorAssets: [{ package: ASSET_SOURCE, from: 'core/js/core/app-shell.js', to: 'assets/js/app-shell.js' }],
        },
      },
    });
    makeConsumer(consumer, pkgDir);
    writeVendoredCopy(pkgDir, 'assets/js/app-shell.js');
    writeSourceAsset(root, 'core/js/core/app-shell.js');
    setTreeTimes(path.join(pkgDir, 'src'), 1000);
    setTreeTimes(path.join(pkgDir, 'dist'), 2000);
    setTreeTimes(sourcePkgDir(root), 3000); // the one file edited after the copy
    writeWatchLock(root);

    const result = await local.ensureFreshLocalDist({ packageName: PKG_NAME, fromDir: consumer });
    assert.strictEqual(result.status, 'stale-linked');
    assert.strictEqual(result.reason, `dist/assets/js/app-shell.js is older than ${ASSET_SOURCE}'s core/js/core/app-shell.js`);
    assert.strictEqual(fs.existsSync(builtSentinel(pkgDir)), false);
  });

  test('a vendorAssets destination that was never vendored is stale', async () => {
    const scratch = mkTmp('omega-freshness-');
    const root = path.join(scratch, 'monorepo');
    const pkgDir = path.join(root, 'packages', 'pkg');
    const consumer = path.join(scratch, 'consumer');
    makeFakeMonorepo(root);
    makePkg(pkgDir, {
      manifest: { omega: { vendorAssets: [{ package: ASSET_SOURCE, from: 'themes', to: 'assets/themes' }] } },
    });
    makeConsumer(consumer, pkgDir);
    writeSourceAsset(root, 'themes/classy/theme.scss');
    setTreeTimes(path.join(pkgDir, 'src'), 1000);
    setTreeTimes(path.join(pkgDir, 'dist'), 5000); // newer than the source, and still missing the copy
    setTreeTimes(sourcePkgDir(root), 2000);
    writeWatchLock(root);

    const result = await local.ensureFreshLocalDist({ packageName: PKG_NAME, fromDir: consumer });
    assert.strictEqual(result.status, 'stale-linked');
    assert.strictEqual(result.reason, `dist/assets/themes was never vendored from ${ASSET_SOURCE}'s themes`);
    assert.strictEqual(fs.existsSync(builtSentinel(pkgDir)), false);
  });

  test('a foreign-scope vendorAssets entry is skipped, not mismapped', async () => {
    const scratch = mkTmp('omega-freshness-');
    const root = path.join(scratch, 'monorepo');
    const pkgDir = path.join(root, 'packages', 'pkg');
    const consumer = path.join(scratch, 'consumer');
    makeFakeMonorepo(root);
    makePkg(pkgDir, {
      // Short name 'web' collides with the monorepo dir a real entry maps to —
      // the scope guard must skip it before the packages/web comparison runs
      manifest: { omega: { vendorAssets: [{ package: '@types/web', from: 'themes', to: 'assets/themes' }] } },
    });
    makeConsumer(consumer, pkgDir);
    writeSourceAsset(root, 'themes/classy/theme.scss');
    setTreeTimes(path.join(pkgDir, 'src'), 1000);
    setTreeTimes(path.join(pkgDir, 'dist'), 2000); // missing the copy AND older than the source
    setTreeTimes(sourcePkgDir(root), 3000);

    const result = await local.ensureFreshLocalDist({ packageName: PKG_NAME, fromDir: consumer });
    assert.strictEqual(result.status, 'fresh');
  });

  // ---- the live watch: bounded grace, then the verdict
  test('stale under a live watch lock is reported once the bounded recheck expires', async () => {
    const scratch = mkTmp('omega-freshness-');
    const root = path.join(scratch, 'monorepo');
    const pkgDir = path.join(root, 'packages', 'pkg');
    const consumer = path.join(scratch, 'consumer');
    makeFakeMonorepo(root);
    makePkg(pkgDir);
    makeConsumer(consumer, pkgDir);
    setTreeTimes(path.join(pkgDir, 'dist'), 1000);
    setTreeTimes(path.join(pkgDir, 'src'), 2000); // stale, and no watcher ever copies
    writeWatchLock(root);

    const result = await local.ensureFreshLocalDist({ packageName: PKG_NAME, fromDir: consumer });
    assert.strictEqual(result.status, 'stale-linked'); // the grace expired, and a WATCHED monorepo link is still read-only
    assert.strictEqual(result.monorepoRoot, root); // the monorepo whose watch the message says to wait for
    assert.strictEqual(fs.existsSync(builtSentinel(pkgDir)), false);
  });

  test('a watcher copy landing inside the grace window is a heal by the watch (rebuilt/watch)', async (t) => {
    const scratch = mkTmp('omega-freshness-');
    const root = path.join(scratch, 'monorepo');
    const pkgDir = path.join(root, 'packages', 'pkg');
    const consumer = path.join(scratch, 'consumer');
    makeFakeMonorepo(root);
    makePkg(pkgDir);
    makeConsumer(consumer, pkgDir);
    setTreeTimes(path.join(pkgDir, 'dist'), 1000);
    setTreeTimes(path.join(pkgDir, 'src'), 2000); // stale
    writeWatchLock(root);

    // A stand-in watcher: a real process that lands the src→dist copy shortly
    // after boot — well inside the grace window, well after the first check.
    const watcherPath = path.join(scratch, 'watcher.js');
    fs.writeFileSync(watcherPath, [
      "const fs = require('fs');",
      `const when = new Date(3000 * 1000);`,
      `setTimeout(() => fs.utimesSync(${JSON.stringify(path.join(pkgDir, 'dist', 'index.js'))}, when, when), 150);`,
      '',
    ].join('\n'));
    const watcher = spawn(process.execPath, [watcherPath], { stdio: 'ignore' });
    t.after(() => watcher.kill());

    const result = await local.ensureFreshLocalDist({ packageName: PKG_NAME, fromDir: consumer });
    assert.strictEqual(result.status, 'rebuilt'); // a heal is a heal — the caller re-execs
    assert.strictEqual(result.by, 'watch');
    assert.strictEqual(buildCount(pkgDir), 0); // the watch built it, not us
    assert.strictEqual(fs.existsSync(builtSentinel(pkgDir)), false);
  });

  // ---- the per-package heal lock
  test('two CLIs healing the same stale package produce exactly one build', () => {
    const scratch = mkTmp('omega-freshness-');
    const pkgDir = path.join(scratch, 'pkg');
    const consumer = path.join(scratch, 'consumer');
    makePkg(pkgDir, { buildMs: 500 }); // slow enough that the second CLI really contends
    makeConsumer(consumer, pkgDir);
    setTreeTimes(path.join(pkgDir, 'dist'), 1000);
    setTreeTimes(path.join(pkgDir, 'src'), 2000);

    const cliPath = path.join(consumer, 'cli.js');
    fs.writeFileSync(cliPath, [
      `const local = require(${JSON.stringify(require.resolve('../../../src/local'))});`,
      `local.ensureFreshLocalDist({ packageName: ${JSON.stringify(PKG_NAME)}, fromDir: __dirname })`,
      "  .then((result) => console.log('STATUS ' + result.status + ':' + result.by));",
      '',
    ].join('\n'));

    const env = Object.assign({}, process.env);
    delete env.OMEGA_SKIP_FRESHNESS;
    delete env.OMEGA_FRESH_REEXEC;
    const heal = async () => {
      const cli = start(process.execPath, [cliPath], { cwd: consumer, env });
      await cli.done;
      return (cli.stdout().match(/STATUS (\S+)/) || [])[1];
    };

    return Promise.all([heal(), heal()]).then((statuses) => {
      // The loser re-checked instead of rebuilding — but it booted from the
      // stale dist too, so it reports a heal (by: peer) and re-execs like the winner
      assert.deepStrictEqual(statuses.sort(), ['rebuilt:peer', 'rebuilt:self']);
      assert.strictEqual(buildCount(pkgDir), 1);
      assert.strictEqual(fs.existsSync(path.join(pkgDir, local.HEAL_LOCK)), false); // released
    });
  });

  test('a heal lock whose owner is gone is stolen, not waited on', async () => {
    const scratch = mkTmp('omega-freshness-');
    const pkgDir = path.join(scratch, 'pkg');
    const consumer = path.join(scratch, 'consumer');
    makePkg(pkgDir);
    makeConsumer(consumer, pkgDir);
    setTreeTimes(path.join(pkgDir, 'dist'), 1000);
    setTreeTimes(path.join(pkgDir, 'src'), 2000);

    const deadPid = spawnSync(process.execPath, ['-e', '']).pid; // a pid that has certainly exited
    const lockDir = path.join(pkgDir, local.HEAL_LOCK);
    fs.mkdirSync(lockDir, { recursive: true });
    fs.writeFileSync(path.join(lockDir, 'owner.json'), JSON.stringify({ pid: deadPid, startedAt: new Date().toISOString() }));

    const result = await local.ensureFreshLocalDist({ packageName: PKG_NAME, fromDir: consumer });
    assert.strictEqual(result.status, 'rebuilt');
    assert.strictEqual(fs.existsSync(lockDir), false);
  });

  // No process outlives a start of the computer, so the pid in such a file is a stranger's: here this process's own
  test('a lock or marker from before the last start of the computer is nobody\'s, though its pid runs: a run that must hold the lock gets it, and no watch or pass is up', async () => {
    const root = path.join(mkTmp('omega-freshness-'), 'monorepo');
    const owner = { pid: process.pid, startedAt: new Date(Date.now() - (os.uptime() + 3600) * 1000).toISOString() };
    const heldBefore = [path.join(local.HEAL_LOCK, 'owner.json'), local.WATCH_LOCK, local.VENDOR_PROPAGATION_LOCK].map((file) => path.join(root, file));
    heldBefore.forEach((file) => jetpack.write(file, owner));

    assert.strictEqual(await local.withHealLock(root, async () => 'ran', { mustHold: true }), 'ran');
    assert.strictEqual(local.readLiveWatchPid(root), null);
    assert.strictEqual(local.vendorPropagationActive(root), false);
    assert.deepStrictEqual(heldBefore.filter((file) => fs.existsSync(file)), []);
  });

  test('a stop during the rebuild ends the prepare it started, releases the heal lock and runs no command', { skip: process.platform === 'win32' && 'no signal reaches a process on Windows' }, async (t) => {
    const scratch = mkTmp('omega-freshness-');
    const pkgDir = path.join(scratch, 'pkg');
    const consumer = path.join(scratch, 'consumer');
    const pidFile = path.join(scratch, 'prepare.pid');
    makePkg(pkgDir);
    fs.writeFileSync(path.join(pkgDir, 'build.js'), `require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000);`);
    makeConsumer(consumer, pkgDir);
    setTreeTimes(path.join(pkgDir, 'dist'), 1000);
    setTreeTimes(path.join(pkgDir, 'src'), 2000); // stale

    const cli = start(...wiredCli(consumer, PKG_NAME));
    t.after(async () => {
      if (alive(pidIn(pidFile))) process.kill(pidIn(pidFile), 'SIGKILL');
      await cli.end('SIGKILL');
    });
    await t.waitFor(() => assert.ok(pidIn(pidFile) > 0, cli.output()), { timeout: SPAWN_TIMEOUT, interval: 50 });
    assert.strictEqual(fs.existsSync(path.join(pkgDir, local.HEAL_LOCK)), true, 'the rebuild holds the lock');

    cli.child.kill('SIGTERM');
    const { status } = await cli.done;

    assert.strictEqual(status, 143, cli.output());
    assert.strictEqual(alive(pidIn(pidFile)), false, 'the prepare ended with the command');
    assert.strictEqual(fs.existsSync(path.join(pkgDir, local.HEAL_LOCK)), false, 'the next boot waits on no lock');
    assert.strictEqual(cli.stdout().includes('CLI_RAN'), false, 'no command ran on a half-built dist');
  });

  // ---- watcher liveness
  test('a monorepo-linked boot with no live watch lock warns once, naming npm start', () => {
    const scratch = mkTmp('omega-freshness-');
    const root = path.join(scratch, 'monorepo');
    const pkgDir = path.join(root, 'packages', 'pkg');
    const consumer = path.join(scratch, 'consumer');
    makeFakeMonorepo(root);
    makePkg(pkgDir);
    makeConsumer(consumer, pkgDir);
    setTreeTimes(path.join(pkgDir, 'src'), 1000);
    setTreeTimes(path.join(pkgDir, 'dist'), 2000); // fresh — the warning is about liveness, not staleness

    // Two checks in ONE process: the warning is once per boot, not once per call.
    const cliPath = path.join(consumer, 'cli.js');
    fs.writeFileSync(cliPath, [
      `const local = require(${JSON.stringify(require.resolve('../../../src/local'))});`,
      `const check = () => local.ensureFreshLocalDist({ packageName: ${JSON.stringify(PKG_NAME)}, fromDir: __dirname });`,
      "(async () => console.log('STATUS ' + (await check()).status + ' ' + (await check()).status))();",
      '',
    ].join('\n'));

    const env = Object.assign({}, process.env);
    delete env.OMEGA_SKIP_FRESHNESS;
    delete env.OMEGA_FRESH_REEXEC;
    const withoutWatch = run(process.execPath, [cliPath], { cwd: consumer, env });
    assert.strictEqual(withoutWatch.stdout.includes('STATUS fresh fresh'), true, withoutWatch.stderr);
    assert.strictEqual((withoutWatch.stderr.match(/watch is not running/g) || []).length, 1);
    assert.match(withoutWatch.stderr, /npm start/);

    // Same boot with the watch alive (this test process owns the lock): silent.
    writeWatchLock(root);
    const withWatch = run(process.execPath, [cliPath], { cwd: consumer, env });
    assert.strictEqual(withWatch.stderr.includes('watch is not running'), false);
  });

  test('a registry install never warns about the watch', () => {
    const scratch = mkTmp('omega-freshness-');
    const consumer = path.join(scratch, 'consumer');
    const installed = path.join(consumer, 'node_modules', '@scratch', 'pkg');
    fs.mkdirSync(consumer, { recursive: true });
    fs.writeFileSync(path.join(consumer, 'package.json'), `${JSON.stringify({ name: 'consumer', version: '0.0.0' })}\n`);
    makePkg(installed);

    const cliPath = path.join(consumer, 'cli.js');
    fs.writeFileSync(cliPath, [
      `const local = require(${JSON.stringify(require.resolve('../../../src/local'))});`,
      `local.ensureFreshLocalDist({ packageName: ${JSON.stringify(PKG_NAME)}, fromDir: __dirname }).then(({ status }) => console.log('STATUS ' + status));`,
      '',
    ].join('\n'));

    const env = Object.assign({}, process.env);
    delete env.OMEGA_SKIP_FRESHNESS;
    delete env.OMEGA_FRESH_REEXEC;
    const result = run(process.execPath, [cliPath], { cwd: consumer, env });
    assert.strictEqual(result.stdout.includes('STATUS registry'), true, result.stderr);
    assert.strictEqual(result.stderr.includes('watch is not running'), false);
  });

  test('a failing prepare reports rebuild-failed and continues', async () => {
    const scratch = mkTmp('omega-freshness-');
    const pkgDir = path.join(scratch, 'pkg');
    const consumer = path.join(scratch, 'consumer');
    makePkg(pkgDir);
    fs.writeFileSync(path.join(pkgDir, 'build.js'), 'process.exit(1);\n');
    makeConsumer(consumer, pkgDir);
    setTreeTimes(path.join(pkgDir, 'dist'), 1000);
    setTreeTimes(path.join(pkgDir, 'src'), 2000);

    const result = await local.ensureFreshLocalDist({ packageName: PKG_NAME, fromDir: consumer });
    assert.strictEqual(result.status, 'rebuild-failed');
  });

  // ---- freshnessBoot
  test('freshnessBoot runs once per process (module-level once-flag)', async () => {
    // The skip hatch is the safe path: it never rebuilds or re-execs in-process.
    const env = ownEnv({ OMEGA_SKIP_FRESHNESS: '1' });
    const first = await local.freshnessBoot({ packageName: PKG_NAME, fromDir: mkTmp('omega-freshness-'), env });
    const second = await local.freshnessBoot({ packageName: PKG_NAME, fromDir: mkTmp('omega-freshness-'), env });
    assert.strictEqual(first.status, 'skipped');
    assert.strictEqual(second.status, 'already-checked');
  });

  test('integration: a wired CLI on a stale link rebuilds and re-execs exactly once', () => {
    const scratch = mkTmp('omega-freshness-');
    const pkgDir = path.join(scratch, 'pkg');
    const consumer = path.join(scratch, 'consumer');
    makePkg(pkgDir);
    makeConsumer(consumer, pkgDir);
    setTreeTimes(path.join(pkgDir, 'dist'), 1000);
    setTreeTimes(path.join(pkgDir, 'src'), 2000); // stale

    const result = runWiredCli(consumer, PKG_NAME);

    assert.strictEqual(result.status, 0, describeRun(result));
    assert.strictEqual(fs.existsSync(builtSentinel(pkgDir)), true); // rebuilt
    assert.strictEqual((result.stderr.match(/rebuilding/g) || []).length, 1); // one loud rebuild line
    assert.deepStrictEqual(result.stdout.match(/CLI_RAN reexec=\d/g), ['CLI_RAN reexec=1']); // the command ran ONCE, in the re-exec
  });

  test('a stale link is rebuilt before the command line is read: a line the parse refuses still gets the build', () => {
    const scratch = mkTmp('omega-freshness-');
    const pkgDir = path.join(scratch, 'pkg');
    const consumer = path.join(scratch, 'consumer');
    makePkg(pkgDir);
    makeConsumer(consumer, pkgDir);
    setTreeTimes(path.join(pkgDir, 'dist'), 1000);
    setTreeTimes(path.join(pkgDir, 'src'), 2000); // stale

    const result = runWiredCli(consumer, PKG_NAME, ['deploy', '--yes=1']);

    assert.strictEqual(result.status, 1, describeRun(result));
    assert.match(result.stderr, /--yes takes no value/);
    assert.strictEqual(buildCount(pkgDir), 1, 'the build came first');
  });

  test('a bare migrate boot on a stale link builds nothing; migrate --execute heals', () => {
    const scratch = mkTmp('omega-freshness-');
    const pkgDir = path.join(scratch, 'pkg');
    const consumer = path.join(scratch, 'consumer');
    makePkg(pkgDir);
    makeConsumer(consumer, pkgDir);
    setTreeTimes(path.join(pkgDir, 'dist'), 1000);
    setTreeTimes(path.join(pkgDir, 'src'), 2000); // stale

    const report = runWiredCli(consumer, PKG_NAME, ['migrate']);

    assert.strictEqual(report.status, 0, describeRun(report));
    assert.deepStrictEqual(report.stdout.match(/CLI_RAN reexec=\d/g), ['CLI_RAN reexec=0'], 'the first start runs the verb');
    assert.strictEqual(buildCount(pkgDir), 0, 'a report rebuilds no dist');

    const execute = runWiredCli(consumer, PKG_NAME, ['migrate', '--execute']);

    assert.strictEqual(execute.status, 0, describeRun(execute));
    assert.strictEqual(buildCount(pkgDir), 1, 'a writing run heals as every verb does');
    assert.deepStrictEqual(execute.stdout.match(/CLI_RAN reexec=\d/g), ['CLI_RAN reexec=1']);
  });

  test('a stale @omega.js/* runtime dep of the host heals too', () => {
    const scratch = mkTmp('omega-freshness-');
    const hostDir = path.join(scratch, 'host');
    const depDir = path.join(scratch, 'dep');
    const consumer = path.join(scratch, 'consumer');
    // The web→client shape: the CLI host is fresh, the dep whose dist the host's
    // bundle carries verbatim is not — healing only the host serves stale code.
    makeOmegaPkg(hostDir, HOST_NAME, { [DEP_NAME]: '*' });
    makeOmegaPkg(depDir, DEP_NAME);
    linkPkg(hostDir, DEP_NAME, depDir);
    makeConsumerRoot(consumer);
    linkPkg(consumer, HOST_NAME, hostDir);
    setTreeTimes(path.join(hostDir, 'src'), 1000);
    setTreeTimes(path.join(hostDir, 'dist'), 2000); // host fresh
    setTreeTimes(path.join(depDir, 'dist'), 1000);
    setTreeTimes(path.join(depDir, 'src'), 2000); // dep stale

    const result = runWiredCli(consumer, HOST_NAME);

    assert.strictEqual(result.status, 0, describeRun(result));
    assert.strictEqual(fs.existsSync(builtSentinel(depDir)), true, result.stdout); // the DEP got healed
    assert.strictEqual(buildCount(hostDir), 0); // the host was fresh — nothing to build
    assert.deepStrictEqual(result.stdout.match(/CLI_RAN reexec=\d/g), ['CLI_RAN reexec=1']); // a dep heal re-execs like any other
  });

  test('a fresh host and dep leave the boot alone', () => {
    const scratch = mkTmp('omega-freshness-');
    const hostDir = path.join(scratch, 'host');
    const depDir = path.join(scratch, 'dep');
    const consumer = path.join(scratch, 'consumer');
    makeOmegaPkg(hostDir, HOST_NAME, { [DEP_NAME]: '*' });
    makeOmegaPkg(depDir, DEP_NAME);
    linkPkg(hostDir, DEP_NAME, depDir);
    makeConsumerRoot(consumer);
    linkPkg(consumer, HOST_NAME, hostDir);
    for (const dir of [hostDir, depDir]) {
      setTreeTimes(path.join(dir, 'src'), 1000);
      setTreeTimes(path.join(dir, 'dist'), 2000);
    }

    const result = runWiredCli(consumer, HOST_NAME);

    assert.strictEqual(result.status, 0, describeRun(result));
    assert.deepStrictEqual(result.stdout.match(/CLI_RAN reexec=\d/g), ['CLI_RAN reexec=0']); // no re-exec
    assert.strictEqual(buildCount(hostDir) + buildCount(depDir), 0);
  });

  test('the check list is deps-first, host-last, and a dependency cycle terminates', () => {
    const scratch = mkTmp('omega-freshness-');
    const hostDir = path.join(scratch, 'host');
    const depDir = path.join(scratch, 'dep');
    const consumer = path.join(scratch, 'consumer');
    makeOmegaPkg(hostDir, HOST_NAME, { [DEP_NAME]: '*' });
    makeOmegaPkg(depDir, DEP_NAME, { [HOST_NAME]: '*' }); // back-edge: A → B → A
    linkPkg(hostDir, DEP_NAME, depDir);
    linkPkg(depDir, HOST_NAME, hostDir);
    makeConsumerRoot(consumer);
    linkPkg(consumer, HOST_NAME, hostDir);

    const list = local.freshnessCheckList({ packageName: HOST_NAME, fromDir: consumer });
    assert.deepStrictEqual(list.map((entry) => entry.packageName), [DEP_NAME, HOST_NAME]);
    assert.strictEqual(list[0].fromDir, hostDir); // each dep resolves from ITS depender
  });

  test('a dep that resolves to a registry install is checked but not walked', async () => {
    const scratch = mkTmp('omega-freshness-');
    const hostDir = path.join(scratch, 'host');
    const granddepDir = path.join(scratch, 'granddep');
    const consumer = path.join(scratch, 'consumer');
    makeOmegaPkg(hostDir, HOST_NAME, { [DEP_NAME]: '*' });
    const installed = path.join(hostDir, 'node_modules', DEP_NAME); // a REAL dir under node_modules
    makeOmegaPkg(installed, DEP_NAME, { [GRANDDEP_NAME]: '*' });
    makeOmegaPkg(granddepDir, GRANDDEP_NAME);
    linkPkg(installed, GRANDDEP_NAME, granddepDir);
    makeConsumerRoot(consumer);
    linkPkg(consumer, HOST_NAME, hostDir);

    const list = local.freshnessCheckList({ packageName: HOST_NAME, fromDir: consumer });
    assert.deepStrictEqual(list.map((entry) => entry.packageName), [DEP_NAME, HOST_NAME]); // no granddep
    assert.strictEqual((await local.ensureFreshLocalDist(list[0])).status, 'registry');
  });

  test('the walk is transitive through dependencies and never through devDependencies', () => {
    const scratch = mkTmp('omega-freshness-');
    const hostDir = path.join(scratch, 'host');
    const depDir = path.join(scratch, 'dep');
    const granddepDir = path.join(scratch, 'granddep');
    const devdepDir = path.join(scratch, 'devdep');
    const consumer = path.join(scratch, 'consumer');
    // host → dep → granddep, and a devDependency that is just as linkable: the
    // depth stops at nothing a consumer RUNS, and starts at nothing it doesn't.
    makeOmegaPkg(hostDir, HOST_NAME, { [DEP_NAME]: '*' });
    makeOmegaPkg(depDir, DEP_NAME, { [GRANDDEP_NAME]: '*' }, { [DEVDEP_NAME]: '*' });
    makeOmegaPkg(granddepDir, GRANDDEP_NAME);
    makeOmegaPkg(devdepDir, DEVDEP_NAME);
    linkPkg(hostDir, DEP_NAME, depDir);
    linkPkg(depDir, GRANDDEP_NAME, granddepDir);
    linkPkg(depDir, DEVDEP_NAME, devdepDir); // resolvable, and still not walked
    makeConsumerRoot(consumer);
    linkPkg(consumer, HOST_NAME, hostDir);

    const list = local.freshnessCheckList({ packageName: HOST_NAME, fromDir: consumer });
    assert.deepStrictEqual(list.map((entry) => entry.packageName), [GRANDDEP_NAME, DEP_NAME, HOST_NAME]);
    assert.strictEqual(list[0].fromDir, depDir); // the granddep resolved from ITS depender
  });

  // ---- linked into the monorepo is READ-ONLY to consumer builds WHILE THE WATCH
  // RUNS — and heals itself when it does not
  test('a stale monorepo-linked package under a live watch is reported, never rebuilt in place', async () => {
    const scratch = mkTmp('omega-freshness-');
    const root = path.join(scratch, 'monorepo');
    const pkgDir = path.join(root, 'packages', 'pkg');
    const consumer = path.join(scratch, 'consumer');
    makeFakeMonorepo(root);
    makePkg(pkgDir);
    makeConsumer(consumer, pkgDir);
    setTreeTimes(path.join(pkgDir, 'dist'), 1000);
    setTreeTimes(path.join(pkgDir, 'src'), 2000); // a src edit the watch has not landed yet
    writeWatchLock(root); // and the watch that owns landing it is alive
    const distMtime = fs.statSync(path.join(pkgDir, 'dist', 'index.js')).mtimeMs;

    const result = await local.ensureFreshLocalDist({ packageName: PKG_NAME, fromDir: consumer });

    assert.strictEqual(result.status, 'stale-linked');
    assert.strictEqual(result.reason, 'dist/index.js is older than src/index.js');
    assert.strictEqual(result.monorepoRoot, root);
    // The whole point: no prepare ran, so no dist purge and no cache refetch, and
    // the package dir is byte-for-byte what the watch left there.
    assert.strictEqual(buildCount(pkgDir), 0);
    assert.strictEqual(fs.statSync(path.join(pkgDir, 'dist', 'index.js')).mtimeMs, distMtime);
    assert.strictEqual(fs.existsSync(builtSentinel(pkgDir)), false);
    assert.strictEqual(fs.existsSync(path.join(pkgDir, '.omega')), false); // not even a lock is written
  });

  test('a stale monorepo link with the watch DOWN heals in place under the heal lock', async () => {
    const scratch = mkTmp('omega-freshness-');
    const root = path.join(scratch, 'monorepo');
    const pkgDir = path.join(root, 'packages', 'pkg');
    const consumer = path.join(scratch, 'consumer');
    makeFakeMonorepo(root);
    makePkg(pkgDir);
    makeConsumer(consumer, pkgDir);
    setTreeTimes(path.join(pkgDir, 'dist'), 1000);
    setTreeTimes(path.join(pkgDir, 'src'), 2000); // stale, and no watch lock: nothing else owns the rebuild

    const result = await local.ensureFreshLocalDist({ packageName: PKG_NAME, fromDir: consumer });

    assert.strictEqual(result.status, 'rebuilt');
    assert.strictEqual(result.by, 'self');
    assert.strictEqual(buildCount(pkgDir), 1);
    assert.strictEqual(fs.existsSync(builtSentinel(pkgDir)), true);
    assert.strictEqual(fs.existsSync(path.join(pkgDir, local.HEAL_LOCK)), false); // taken like any heal, and released
  });

  test('the watch-down heal re-execs the invocation and still warns about the dead watch', () => {
    const scratch = mkTmp('omega-freshness-');
    const root = path.join(scratch, 'monorepo');
    const pkgDir = path.join(root, 'packages', 'pkg');
    const consumer = path.join(scratch, 'consumer');
    makeFakeMonorepo(root);
    makePkg(pkgDir, { withDist: false }); // the brand-boot shape: a linked dist nobody ever built
    makeConsumer(consumer, pkgDir);

    const run = runWiredCli(consumer, PKG_NAME);

    assert.strictEqual(run.status, 0, describeRun(run)); // no loud stop: the boot fixed it
    assert.strictEqual(fs.existsSync(builtSentinel(pkgDir)), true);
    assert.deepStrictEqual(run.stdout.match(/CLI_RAN reexec=\d/g), ['CLI_RAN reexec=1']); // the verb ran ONCE, past the heal
    // The heal freshens this boot; a src edit made during the session still needs
    // the watch, so the once-per-process warning stays on this path.
    assert.strictEqual((run.stderr.match(/watch is not running/g) || []).length, 1, run.stderr);
    assert.match(run.stderr, /npm start/);
    assert.strictEqual(run.stderr.includes('read-only to consumer builds'), false);
  });

  test('a watch-down heal whose prepare FAILS is heal-failed, not a continue-on-stale', async () => {
    const scratch = mkTmp('omega-freshness-');
    const root = path.join(scratch, 'monorepo');
    const pkgDir = path.join(root, 'packages', 'pkg');
    const consumer = path.join(scratch, 'consumer');
    makeFakeMonorepo(root);
    makePkg(pkgDir);
    fs.writeFileSync(path.join(pkgDir, 'build.js'), 'process.exit(3);\n'); // the prepare a broken src gives you
    makeConsumer(consumer, pkgDir);
    setTreeTimes(path.join(pkgDir, 'dist'), 1000);
    setTreeTimes(path.join(pkgDir, 'src'), 2000);

    const result = await local.ensureFreshLocalDist({ packageName: PKG_NAME, fromDir: consumer });

    // The heal was this dist's ONLY chance — nothing else rebuilds it, so the
    // outcome is a stop for the boot, never a plain checkout's warn-and-continue
    assert.strictEqual(result.status, 'heal-failed');
    assert.strictEqual(result.reason, 'dist/index.js is older than src/index.js');
    assert.strictEqual(result.monorepoRoot, root);
    assert.match(result.failure, /npm run prepare exited 3/);
    assert.strictEqual(fs.existsSync(path.join(pkgDir, local.HEAL_LOCK)), false); // released, failure and all
  });

  test('a failed watch-down heal stops the boot, naming the prepare to run by hand', () => {
    const scratch = mkTmp('omega-freshness-');
    const root = path.join(scratch, 'monorepo');
    const pkgDir = path.join(root, 'packages', 'pkg');
    const consumer = path.join(scratch, 'consumer');
    makeFakeMonorepo(root);
    makePkg(pkgDir, { withDist: false });
    fs.writeFileSync(path.join(pkgDir, 'build.js'), 'process.exit(3);\n');
    makeConsumer(consumer, pkgDir);

    const run = runWiredCli(consumer, PKG_NAME);

    assert.notStrictEqual(run.status, 0, run.stdout); // never boots on the stale dist
    assert.match(run.stderr, new RegExp(escapeRegex(PKG_NAME)));
    assert.match(run.stderr, /npm run prepare/); // what to run
    assert.strictEqual(run.stderr.includes(pkgDir), true, run.stderr); // and where
    assert.strictEqual(run.stdout.includes('CLI_RAN'), false); // the command never ran
  });

  test('the sweep unions the lanes\' check lists and heals a shared dep ONCE', async () => {
    const scratch = mkTmp('omega-freshness-');
    const { depDir, hosts } = makeFanOut(scratch);
    for (const dir of [path.join(scratch, 'host-a'), path.join(scratch, 'host-b')]) {
      setTreeTimes(path.join(dir, 'src'), 1000);
      setTreeTimes(path.join(dir, 'dist'), 2000); // both lane hosts fresh
    }
    setTreeTimes(path.join(depDir, 'dist'), 1000);
    setTreeTimes(path.join(depDir, 'src'), 2000); // the shared dep is not

    const sweep = await local.freshnessSweep({ hosts });

    // The dep is in BOTH lanes' closures and is checked once — two lanes checking
    // it themselves is what let two prepares overlap
    assert.deepStrictEqual(sweep.checked.map((entry) => entry.packageName), [DEP_NAME, HOST_NAME, HOST_B_NAME]);
    assert.deepStrictEqual(sweep.healed, [DEP_NAME]);
    assert.deepStrictEqual(sweep.staleLinked, []);
    assert.strictEqual(buildCount(depDir), 1);
    assert.strictEqual(fs.existsSync(builtSentinel(depDir)), true); // and the dist a lane spawned now would load is complete
  });

  test('the sweep still checks under the boot re-exec guard: a re-execed dev hands the lanes nothing', async () => {
    const scratch = mkTmp('omega-freshness-');
    const { depDir, hosts } = makeFanOut(scratch);
    setTreeTimes(path.join(depDir, 'dist'), 1000);
    setTreeTimes(path.join(depDir, 'src'), 2000);
    // The guard is freshnessBoot's LOOP guard: `omega dev` that healed its own
    // host re-execs with it set, and that process is the one that spawns lanes.
    const env = ownEnv({ OMEGA_FRESH_REEXEC: '1' });
    const sweep = await local.freshnessSweep({ hosts, env });

    assert.deepStrictEqual(sweep.healed, [DEP_NAME]);
    assert.strictEqual(buildCount(depDir), 1);
    assert.strictEqual(env.OMEGA_FRESH_REEXEC, '1', 'and the guard is put back for whatever runs next');
  });

  test('the sweep honours OMEGA_SKIP_FRESHNESS: the test/CI hatch is not a fan-out loophole', async () => {
    const scratch = mkTmp('omega-freshness-');
    const { depDir, hosts } = makeFanOut(scratch);
    setTreeTimes(path.join(depDir, 'dist'), 1000);
    setTreeTimes(path.join(depDir, 'src'), 2000);
    const sweep = await local.freshnessSweep({ hosts, env: ownEnv({ OMEGA_SKIP_FRESHNESS: '1' }) });

    assert.deepStrictEqual(sweep.healed, []);
    assert.strictEqual(buildCount(depDir), 0);
  });

  test('a monorepo-linked stale dist under a live watch comes back from the sweep as the loud stop, nothing built', async (t) => {
    const scratch = mkTmp('omega-freshness-');
    const root = path.join(scratch, 'monorepo');
    const pkgDir = path.join(root, 'packages', 'pkg');
    const consumer = path.join(scratch, 'consumer');
    makeFakeMonorepo(root);
    makePkg(pkgDir);
    makeConsumer(consumer, pkgDir);
    setTreeTimes(path.join(pkgDir, 'dist'), 1000);
    setTreeTimes(path.join(pkgDir, 'src'), 2000);
    writeWatchLock(root);

    let sweep;
    const stderr = await captureError(t, async () => {
      sweep = await local.freshnessSweep({ hosts: [{ packageName: PKG_NAME, fromDir: consumer }] });
    });

    assert.strictEqual(sweep.staleLinked.length, 1);
    assert.strictEqual(sweep.staleLinked[0].packageName, PKG_NAME);
    assert.match(stderr, /read-only to consumer builds/); // the caller stops the boot; the sweep says why
    assert.strictEqual(buildCount(pkgDir), 0);
  });

  test('a monorepo-linked heal that FAILS comes back from the sweep as a loud stop too', async (t) => {
    const scratch = mkTmp('omega-freshness-');
    const root = path.join(scratch, 'monorepo');
    const pkgDir = path.join(root, 'packages', 'pkg');
    const consumer = path.join(scratch, 'consumer');
    makeFakeMonorepo(root);
    makePkg(pkgDir);
    fs.writeFileSync(path.join(pkgDir, 'build.js'), 'process.exit(3);\n');
    makeConsumer(consumer, pkgDir);
    setTreeTimes(path.join(pkgDir, 'dist'), 1000);
    setTreeTimes(path.join(pkgDir, 'src'), 2000); // no watch lock: this boot's heal is the only one coming

    let sweep;
    const stderr = await captureError(t, async () => {
      sweep = await local.freshnessSweep({ hosts: [{ packageName: PKG_NAME, fromDir: consumer }] });
    });

    assert.strictEqual(sweep.healFailed.length, 1);
    assert.strictEqual(sweep.healFailed[0].packageName, PKG_NAME);
    assert.deepStrictEqual(sweep.failed, []); // a monorepo failure is never the continue-on-stale bucket
    assert.match(stderr, /npm run prepare/); // the lanes never spawn; the sweep says what to fix
  });

  test('RED baseline: an unswept fan-out kills the sibling lane, whose dispatcher requires a purged dist', async (t) => {
    const { pkgDir, consumer, binPath } = stageLanes();

    // Lane one heals the stale dist (prepare PURGES dist before
    // recopying) while lane two dispatches through the same package.
    const laneOne = runLane(binPath, consumer);
    await awaitPurged(t, pkgDir);
    const laneTwo = await runLane(binPath, consumer);

    assert.notStrictEqual(laneTwo.status, 0, laneTwo.stdout);
    assert.match(laneTwo.stderr, /Cannot find module/);
    assert.strictEqual(laneTwo.stdout.includes('LANE_OK'), false, 'the lane died before its CLI ever ran');
    assert.strictEqual((await laneOne).status, 0, 'while the rebuilding lane finished fine');
  });

  test('swept first, both lanes boot on a complete dist and neither rebuilds', async () => {
    const { pkgDir, consumer, binPath } = stageLanes();

    const sweep = await local.freshnessSweep({ hosts: [{ packageName: PKG_NAME, fromDir: consumer }] });
    const [laneOne, laneTwo] = await Promise.all([runLane(binPath, consumer), runLane(binPath, consumer)]);

    assert.deepStrictEqual(sweep.healed, [PKG_NAME]);
    assert.strictEqual(laneOne.status, 0, describeRun(laneOne));
    assert.strictEqual(laneTwo.status, 0, describeRun(laneTwo));
    assert.strictEqual(laneOne.stdout.includes('LANE_OK') && laneTwo.stdout.includes('LANE_OK'), true);
    assert.strictEqual(buildCount(pkgDir), 1, 'the ONE rebuild happened before the fan-out — no lane ran a second prepare');
  });

  test('a monorepo-linked dep with no dist fails the build loudly under a live watch, naming it', () => {
    const scratch = mkTmp('omega-freshness-');
    const root = path.join(scratch, 'monorepo');
    const pkgDir = path.join(root, 'packages', 'pkg');
    const consumer = path.join(scratch, 'consumer');
    makeFakeMonorepo(root);
    makePkg(pkgDir, { withDist: false }); // never built here, and never built by us
    makeConsumer(consumer, pkgDir);
    writeWatchLock(root); // the watch that owns the build is alive — this boot waits for it

    const run = runWiredCli(consumer, PKG_NAME);

    assert.strictEqual(run.status, 1, run.stdout);
    assert.match(run.stderr, /read-only to consumer builds/);
    assert.match(run.stderr, /dist\/ is missing/);
    assert.match(run.stderr, /is running but has not landed that build yet/); // wait for that watch, do not build over it
    assert.match(run.stderr, /npm start/);
    assert.strictEqual(run.stderr.includes(root), true, run.stderr); // named, so you know which watch
    assert.strictEqual(buildCount(pkgDir), 0);
    assert.strictEqual(fs.existsSync(path.join(pkgDir, 'dist')), false);
    assert.strictEqual(run.stdout.includes('CLI_RAN'), false); // the command never ran
  });
});
