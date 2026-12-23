/**
 * Local-development linking for the OMEGA monorepo: the single home for every
 * "work against the local framework source" mechanic, in four parts.
 * - finding: the monorepo, a project's install root, its targets and their packages
 * - linking: linkLocalPackages() and its inverse, restoreRegistrySpecs()
 * - watching: the monorepo's src→dist watch, its lock and vendor propagation
 * - freshness: ensureFreshLocalDist() / freshnessBoot(), the dist check at CLI boot
 *
 * Contract: docs/shared/local-dev.md.
 */

// Libraries
const fs = require('fs');
const os = require('os');
const path = require('path');
const { setTimeout: delay } = require('node:timers/promises');
const { createRequire } = require('module');
const { safeInstall } = require('./safe-install');
const { startProgram } = require('./start-program');
const { stopError } = require('./stop-signals');
const { isInside } = require('./typed-path');
const { isReadOnlyVerb } = require('./verbs');
const Logger = require('./logger');
const { writeJson } = require('./write-json');
const { isMonorepoRoot } = require('./monorepo-root');

// Constants
const SCOPE = '@omega.js/';
const DEFAULT_MONOREPO = path.join(os.homedir(), 'Developer', 'Repositories', 'Omega', 'omega');
const WATCH_LOCK = path.join('.omega', 'dev-watch.lock');
// The marker a vendor-propagation pass holds while it re-prepares frameworks:
// the same pid-stamped shape as the watch lock, so an abandoned one
// reads as idle.
const VENDOR_PROPAGATION_LOCK = path.join('.omega', 'vendor-propagation.lock');
// Where scripts/watch-all.js tees its output. A boot that did NOT spawn
// the watch reads its state from here — the file is truncated per launch and
// its header names the pid that owns it.
const WATCH_LOG = path.join('.temp', 'logs', 'watch-all.log');
const WATCH_LOG_HEADER = /^# omega log — \S+ — pid=(\d+)$/;
const WATCH_LOG_POLL_MS = 200;

/**
 * Resolve the Omega monorepo root on this machine. Order: OMEGA_MONOREPO env override →
 * self-location (walk up from this file's REAL path: covers the workspace copy at
 * <root>/packages/devkit/src, copies vendored into a linked framework's dist/vendor/devkit,
 * and consumers living inside the monorepo; a registry install outside it finds no root
 * and falls through) → the conventional clone location.
 * @param {object} [options]
 * @param {object} [options.env] - The environment holding the override (default: process.env).
 * @returns {string} Absolute monorepo root path.
 * @throws {Error} When no candidate is a valid monorepo root.
 */
function resolveMonorepoRoot({ env = process.env } = {}) {
  const fromEnv = env.OMEGA_MONOREPO;
  if (fromEnv) {
    if (!isMonorepoRoot(fromEnv)) {
      throw new Error(`OMEGA_MONOREPO is set but is not the Omega monorepo root: ${fromEnv}`);
    }
    return path.resolve(fromEnv);
  }

  let dir = fs.realpathSync(__dirname);
  while (true) {
    if (isMonorepoRoot(dir)) {
      return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      break;
    }
    dir = parent;
  }

  if (isMonorepoRoot(DEFAULT_MONOREPO)) {
    return DEFAULT_MONOREPO;
  }

  throw new Error(
    `Could not find the Omega monorepo (looked for ${DEFAULT_MONOREPO}). `
    + `Clone it there or set OMEGA_MONOREPO to its root.`
  );
}

/**
 * Map an @omega.js package name to its monorepo package directory.
 * @param {string} monorepoRoot - Monorepo root path.
 * @param {string} name - Package name (e.g. '@omega.js/client').
 * @returns {string} Absolute path to packages/<short-name>.
 */
function packageDir(monorepoRoot, name) {
  return path.join(monorepoRoot, 'packages', name.slice(SCOPE.length));
}

/**
 * Check whether a directory contains at least one targets/<name>/package.json.
 * @param {string} dir - Directory to test.
 * @returns {boolean}
 */
function hasTargets(dir) {
  const targetsDir = path.join(dir, 'targets');
  try {
    return fs.readdirSync(targetsDir).some((entry) => fs.existsSync(path.join(targetsDir, entry, 'package.json')));
  } catch (e) {
    return false;
  }
}

/**
 * Walk up from a starting directory to the folder a project installs from: the
 * brand root (a package.json beside a targets/<name>/package.json, never the
 * Omega monorepo) from anywhere inside a brand, else the nearest project
 * folder, else the starting directory. Never null.
 * @param {string} startDir - Directory to walk up from (usually process.cwd()).
 * @returns {string} Absolute path of the folder the project installs from.
 */
function findInstallRoot(startDir) {
  let dir = path.resolve(startDir);
  let nearestPackage = null;

  while (true) {
    if (fs.existsSync(path.join(dir, 'package.json'))) {
      nearestPackage = nearestPackage || dir;
      if (hasTargets(dir) && !isMonorepoRoot(dir)) {
        return dir;
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      break;
    }
    dir = parent;
  }

  return nearestPackage || path.resolve(startDir);
}

/**
 * List a brand's target directories: the brand root itself plus every
 * targets/<name> that has a package.json.
 * @param {string} brandRoot - Brand root path.
 * @returns {string[]} Absolute target directory paths.
 */
function discoverTargets(brandRoot) {
  const targets = [brandRoot];
  const targetsDir = path.join(brandRoot, 'targets');

  try {
    for (const entry of fs.readdirSync(targetsDir).sort()) {
      const targetDir = path.join(targetsDir, entry);
      if (fs.existsSync(path.join(targetDir, 'package.json'))) {
        targets.push(targetDir);
      }
    }
  } catch (e) {
    // No targets/ directory — standalone brand, the root is the only target
  }

  return targets;
}

/**
 * Collect a target's @omega.js dependencies from its package.json (the ONE
 * manifest at the target root — scripts + runtime deps; src/dist pillar).
 * @param {string} targetDir - Target directory.
 * @returns {Array<{name: string, spec: string, dev: boolean, dir: string}>}
 */
function frameworkPackagesOf(targetDir) {
  const entries = [];

  let pkg;
  try {
    pkg = JSON.parse(fs.readFileSync(path.join(targetDir, 'package.json'), 'utf8'));
  } catch (e) {
    return entries;
  }
  for (const [depKey, dev] of [['dependencies', false], ['devDependencies', true]]) {
    for (const [name, spec] of Object.entries(pkg[depKey] || {})) {
      if (name.startsWith(SCOPE)) {
        entries.push({ name, spec, dev, dir: targetDir });
      }
    }
  }

  return entries;
}

/**
 * Check whether a dependency is already the monorepo copy: the copy
 * `resolvePackageRealDir` finds from dir (npm workspaces hoist installs to the
 * brand root) is the target package directory.
 * @param {string} dir - Directory the dependency is declared in.
 * @param {string} name - Package name.
 * @param {string} targetDir - Monorepo package directory.
 * @returns {boolean}
 */
function isLinkedTo(dir, name, targetDir) {
  return resolvePackageRealDir(name, dir) === fs.realpathSync(targetDir);
}

/**
 * Rewrite one dependency's spec in a manifest, preserving its dev/prod
 * placement (the same in-place rewrite npm does on --save).
 * @param {string} targetDir - Directory holding the package.json.
 * @param {string} name - Dependency name.
 * @param {boolean} dev - Whether the entry lives in devDependencies.
 * @param {string} spec - New spec value.
 */
function setDependencySpec(targetDir, name, dev, spec) {
  const manifestPath = path.join(targetDir, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  pkg[dev ? 'devDependencies' : 'dependencies'][name] = spec;
  writeJson(manifestPath, pkg);
}

/**
 * file: spec path — relative to the declaring manifest, forward slashes.
 * Computed from REAL paths on both ends: symlinks resolve physically, so a
 * spec relativized through an aliased view (macOS /var → /private/var, a
 * symlinked brand dir) would count the wrong number of ups and dangle.
 */
function relativeSpecPath(fromDir, target) {
  return path.relative(fs.realpathSync(fromDir), fs.realpathSync(target)).split(path.sep).join('/');
}

/**
 * Regenerate the install root's OWN lockfile after a flip: inside the
 * omega monorepo the tree install climbs to the monorepo root and writes that
 * lockfile, so the brand's would stay stale. Loaded here rather than at the top:
 * this module runs at every CLI boot (freshnessBoot), and the lockfile read
 * pulls in @omega.js/config, which the boot has no use for.
 * @param {string} installRoot - The brand root (or standalone target).
 * @param {object} options - `logger` (`log`, silent when omitted), and `env`, what npm runs in.
 * @returns {Promise<void>}
 */
function regenerateBrandLockfile(installRoot, { logger, env }) {
  const { regenerateLockfile } = require('./lockfile.js');
  return regenerateLockfile({ root: installRoot, log: logger ? (line) => logger.log(line) : undefined, env });
}

/**
 * Prune the install root's lockfile before a tree install: npm's install
 * honors a locked link just as its lock-only run does. Loaded lazily, as above.
 * @param {string} installRoot - The brand root (or standalone target).
 * @param {object} [logger] - Logger with log (silent when omitted).
 */
function pruneBrandLockfile(installRoot, logger) {
  const { pruneLockfile } = require('./lockfile.js');
  pruneLockfile({ root: installRoot, log: logger ? (line) => logger.log(line) : undefined });
}

/**
 * Throw when any @omega.js package of the tree still resolves into a checkout:
 * a symlink under the install root's or any target's node_modules, or
 * a resolution that lands in a monorepo. The one check `omega i live` ends on.
 * @param {string} installRoot - The brand root (or standalone target).
 */
function assertRegistryTree(installRoot) {
  for (const targetDir of discoverTargets(installRoot)) {
    const scopeDir = path.join(targetDir, 'node_modules', SCOPE);
    // No scope folder here: this target's copies are hoisted, or it has none.
    if (!fs.existsSync(scopeDir)) continue;

    for (const name of fs.readdirSync(scopeDir)) {
      const installed = path.join(scopeDir, name);
      if (fs.lstatSync(installed).isSymbolicLink()) {
        throw new Error(`omega i live left ${installed} linked into ${path.resolve(scopeDir, fs.readlinkSync(installed))}`);
      }
    }
  }

  const monorepoRoot = resolveLinkedMonorepo(installRoot);
  if (monorepoRoot) {
    throw new Error(`omega i live left ${installRoot} linked into ${monorepoRoot}`);
  }
}

/**
 * Whether the install root's lockfile is missing or disagrees with its
 * manifests' @omega.js registry specs: the deploy gate's own read.
 * @param {string} installRoot - The brand root (or standalone target).
 * @returns {boolean}
 */
function brandLockfileStale(installRoot) {
  const { brandLockfileDrift } = require('./brand-version.js');
  const { lock, drift } = brandLockfileDrift({ root: installRoot });
  return !lock || drift.length > 0;
}

/**
 * The one install a flip of the specs ends in, under the lock refresh's own age limit:
 * npm never checks the age of a version the lock already names. The flags are loaded
 * at the call, since update.js requires this file.
 * @param {string} installRoot - The brand root (or standalone target).
 * @param {object} env - The environment npm runs in and is found on.
 * @returns {Promise<string>} As safeInstall answers.
 */
const installFlippedSpecs = (installRoot, env) => safeInstall(`npm install ${require('./update.js').releaseAgeFlags()}`, { log: true, config: { cwd: installRoot }, env });

/**
 * file:-install a brand's @omega.js dependencies from the local monorepo, idempotent.
 * Tree-wide: npm resolves the WHOLE workspace tree on any install, so a SIBLING
 * target's unpublished registry spec would 404 before anything links. Every spec
 * flips first, then ONE install runs, then the brand's OWN lockfile regenerates.
 * @param {object} options - Beside the keys below, `logger` (log/warn, silent when omitted).
 * @param {string} options.dir - Target directory to link from (any target in the brand).
 * @param {string} options.monorepoRoot - Monorepo root path.
 * @param {boolean} [options.dryRun] - Plan only, write and install nothing.
 * @param {object} [options.env] - The environment npm runs in and is found on (default: process.env).
 * @returns {Promise<Array<{name: string, dir: string, target: string, action: 'link'|'skip'|'missing'}>>}
 */
async function linkLocalPackages(options) {
  const { dir, monorepoRoot, logger, dryRun, env = process.env } = options;
  const actions = [];

  const installRoot = findInstallRoot(dir);
  let installNeeded = false;

  // Manifest snapshots for rollback: every spec flips BEFORE the single
  // install, so an install failure must restore the originals — a
  // half-flipped tree is a quiet git-dirty diff someone could commit.
  const manifestBackups = new Map();
  const backupManifest = (targetDir) => {
    const manifestPath = path.join(targetDir, 'package.json');
    if (!manifestBackups.has(manifestPath)) {
      manifestBackups.set(manifestPath, fs.readFileSync(manifestPath, 'utf8'));
    }
  };

  for (const targetDir of discoverTargets(installRoot)) {
    for (const entry of frameworkPackagesOf(targetDir)) {
      const target = packageDir(monorepoRoot, entry.name);

      if (!fs.existsSync(path.join(target, 'package.json'))) {
        actions.push({ name: entry.name, dir: entry.dir, target, action: 'missing' });
        logger && logger.warn(`${entry.name}: no monorepo package at ${target} — skipping`);
        continue;
      }

      const spec = `file:${relativeSpecPath(entry.dir, target)}`;
      if (isLinkedTo(entry.dir, entry.name, target) && entry.spec === spec) {
        actions.push({ name: entry.name, dir: entry.dir, target, action: 'skip' });
        logger && logger.log(`${entry.name}: already linked to the monorepo`);
        continue;
      }

      if (entry.spec === spec) {
        // Spec already correct, only the install is missing — no rewrite,
        // so a committed relative spec is never churned to a new layout.
        actions.push({ name: entry.name, dir: entry.dir, target, action: 'link' });
        logger && logger.log(`${entry.name}: spec already file: — installing`);
        installNeeded = true;
        continue;
      }

      actions.push({ name: entry.name, dir: entry.dir, target, action: 'link' });
      logger && logger.log(`${entry.name}: linking → ${target}`);
      installNeeded = true;
      if (!dryRun) {
        backupManifest(entry.dir);
        setDependencySpec(entry.dir, entry.name, entry.dev, spec);
      }
    }
  }

  if (installNeeded && !dryRun) {
    try {
      await installFlippedSpecs(installRoot, env);
    } catch (error) {
      for (const [manifestPath, contents] of manifestBackups) {
        fs.writeFileSync(manifestPath, contents);
      }
      logger && logger.warn(`install failed — restored ${manifestBackups.size} manifest(s) to their pre-link specs`);
      throw error;
    }

    // Outside the rollback: the install succeeded, so the manifests and the
    // tree already agree, and restoring the manifests now would split them.
    // A failed regeneration puts the lock back itself and throws as what it is.
    await regenerateBrandLockfile(installRoot, { logger, env });
  }

  return actions;
}

/**
 * The inverse of linkLocalPackages(): flip a brand tree's @omega.js `file:` specs
 * to the EXACT version of the linked copy, then ONE `npm install`. Never a caret:
 * the family ships lockstep, and one target floating ahead would put two copies of
 * @omega.js/client in one brand. A failed install restores the manifests.
 * @param {object} options - `logger`, `dryRun` and `env`, as linkLocalPackages takes them, and:
 * @param {string} options.dir - Any directory inside the brand.
 * @param {string} [options.range] - Explicit spec for every flipped entry, used verbatim (e.g. '0.1.0').
 * @returns {Promise<Array<{name: string, dir: string, spec: string, action: 'flip'|'skip'|'unresolvable'}>>}
 */
async function restoreRegistrySpecs(options) {
  const { dir, logger, dryRun, range, env = process.env } = options;
  const actions = [];

  const installRoot = findInstallRoot(dir);
  let installNeeded = false;

  const manifestBackups = new Map();
  const backupManifest = (targetDir) => {
    const manifestPath = path.join(targetDir, 'package.json');
    if (!manifestBackups.has(manifestPath)) {
      manifestBackups.set(manifestPath, fs.readFileSync(manifestPath, 'utf8'));
    }
  };

  for (const targetDir of discoverTargets(installRoot)) {
    for (const entry of frameworkPackagesOf(targetDir)) {
      if (!entry.spec.startsWith('file:')) {
        actions.push({ name: entry.name, dir: entry.dir, spec: entry.spec, action: 'skip' });
        continue;
      }

      let spec = range;
      if (!spec) {
        const target = path.resolve(targetDir, entry.spec.slice('file:'.length));
        try {
          spec = JSON.parse(fs.readFileSync(path.join(target, 'package.json'), 'utf8')).version;
        } catch (e) {
          actions.push({ name: entry.name, dir: entry.dir, spec: entry.spec, action: 'unresolvable' });
          logger && logger.warn(`${entry.name}: cannot read ${target}/package.json — pass { range } or fix the link`);
          continue;
        }
      }

      actions.push({ name: entry.name, dir: entry.dir, spec, action: 'flip' });
      logger && logger.log(`${entry.name}: ${entry.spec} → ${spec}`);
      installNeeded = true;
      if (!dryRun) {
        backupManifest(entry.dir);
        setDependencySpec(entry.dir, entry.name, entry.dev, spec);
      }
    }
  }

  if (dryRun) return actions;

  if (installNeeded) {
    // The prune below rewrites the lock, so a failed install puts it back too.
    const lockPath = path.join(installRoot, 'package-lock.json');
    const lockBackup = fs.existsSync(lockPath) ? fs.readFileSync(lockPath, 'utf8') : null;

    try {
      // BEFORE the install: npm keeps a locked link whose checkout
      // satisfies the flipped spec, in the lock and in node_modules' hidden lock.
      pruneBrandLockfile(installRoot, logger);
      fs.rmSync(path.join(installRoot, 'node_modules', '.package-lock.json'), { force: true });
      await installFlippedSpecs(installRoot, env);
    } catch (error) {
      for (const [manifestPath, contents] of manifestBackups) {
        fs.writeFileSync(manifestPath, contents);
      }
      if (lockBackup !== null) fs.writeFileSync(lockPath, lockBackup);
      logger && logger.warn(`install failed — restored ${manifestBackups.size} manifest(s) to their file: specs`);
      throw error;
    }

    // Outside the rollback, as in linkLocalPackages: the flipped manifests and
    // the installed tree agree, so only the lock is left to heal.
    await regenerateBrandLockfile(installRoot, { logger, env });
  } else if (brandLockfileStale(installRoot)) {
    // Nothing to flip, but the lock still disagrees (the specs were flipped
    // before the lock was ever regenerated): this verb is the fix the deploy's
    // lockfile gate names, so it heals the lock here too.
    await regenerateBrandLockfile(installRoot, { logger, env });
  }

  // Every run, not only after an install: a brand already on registry specs
  // can still be linked, which is the state this verb exists to end.
  assertRegistryTree(installRoot);

  return actions;
}

/**
 * Read a pid-stamped lock file and return the live owner pid — clearing the
 * file when its process is gone. Signal 0 delivers nothing; it only asks
 * whether the pid is still there.
 * @param {string} lockPath - Absolute path of the lock file.
 * @returns {number|null} Live pid, or null when unlocked (or stale).
 */
function readLivePid(lockPath) {
  let pid;

  try {
    pid = JSON.parse(fs.readFileSync(lockPath, 'utf8')).pid;
  } catch (e) {
    return null;
  }

  try {
    process.kill(pid, 0);
    return pid;
  } catch (e) {
    // Stale lock — the owning process is gone
    fs.rmSync(lockPath, { force: true });
    return null;
  }
}

/**
 * Read the watch lock and return the live owner pid — clearing the lock when
 * its process is gone.
 * @param {string} monorepoRoot - Monorepo root path.
 * @returns {number|null} Live pid, or null when unlocked.
 */
function readLiveWatchPid(monorepoRoot) {
  return readLivePid(path.join(monorepoRoot, WATCH_LOCK));
}

/**
 * Whether a vendor-propagation pass is re-preparing the frameworks right now:
 * a marker
 * whose owner process is gone (a watch killed mid-pass) reads as idle.
 * @param {string} monorepoRoot - Monorepo root path.
 * @returns {boolean}
 */
function vendorPropagationActive(monorepoRoot) {
  return readLivePid(path.join(monorepoRoot, VENDOR_PROPAGATION_LOCK)) !== null;
}

/**
 * Take the single-instance watch lock for this process.
 * @param {string} monorepoRoot - Monorepo root path.
 * @returns {{acquired: boolean, pid: number}} pid is the lock owner (ours on success).
 */
function acquireWatchLock(monorepoRoot) {
  const livePid = readLiveWatchPid(monorepoRoot);
  if (livePid) {
    return { acquired: false, pid: livePid };
  }

  const lockPath = path.join(monorepoRoot, WATCH_LOCK);
  writeJson(lockPath, { pid: process.pid, startedAt: new Date().toISOString() });
  return { acquired: true, pid: process.pid };
}

/**
 * Release the watch lock — only when this process owns it.
 * @param {string} monorepoRoot - Monorepo root path.
 */
function releaseWatchLock(monorepoRoot) {
  const lockPath = path.join(monorepoRoot, WATCH_LOCK);
  try {
    if (JSON.parse(fs.readFileSync(lockPath, 'utf8')).pid === process.pid) {
      fs.rmSync(lockPath, { force: true });
    }
  } catch (e) {
    // No lock (or unreadable) — nothing to release
  }
}

/**
 * The monorepo a brand's `@omega.js/*` dependencies actually resolve INTO, or
 * null when they come from the registry.
 *
 * Asks resolution, never the manifest: a `file:` spec can be stale, an install
 * can overwrite a link, and npm-workspace hoisting puts the copy at the brand
 * root rather than the target. The first dependency of any target that lands
 * in a `packages/<name>` directory under a monorepo root answers the question:
 * a brand is linked as a whole, never one target at a time.
 * @param {string} brandRoot - Brand root path.
 * @returns {string|null} Absolute monorepo root, or null for a registry install.
 */
function resolveLinkedMonorepo(brandRoot) {
  for (const targetDir of discoverTargets(brandRoot)) {
    for (const entry of frameworkPackagesOf(targetDir)) {
      const realDir = resolvePackageRealDir(entry.name, targetDir);
      if (!isLocalCheckout(realDir)) {
        continue;
      }

      // <root>/packages/<name> — the layout packageDir() writes and every
      // link points at.
      const monorepoRoot = path.dirname(path.dirname(realDir));
      if (isMonorepoRoot(monorepoRoot)) {
        return monorepoRoot;
      }
    }
  }

  return null;
}

// Bound on the wait for a fresh watch's initial prepare: a package that never
// reports must delay a boot, never strand it.
const WATCH_READY_TIMEOUT_MS = 120000;

/**
 * Readiness tracker for the monorepo watch's initial prepare, fed the watch's
 * own stdout lines.
 *
 * The watch announces its roster of N packages, and each prints a ready line
 * behind its `[name]` prefix once its first pass has landed. It repeats that line
 * on every later rebuild, so DISTINCT prefixes are counted: one chatty package can
 * never stand in for one still preparing.
 * @returns {{push: function, isReady: function, pending: function}} push(line)
 *   consumes one stdout line; pending() names the roster entries yet to report.
 */
function createWatchReadyTracker() {
  let expected = null;
  let roster = [];
  const reported = new Set();

  return {
    push(line) {
      const text = line.trim();

      // The shared-package roster line (`Watching N shared packages ...`)
      // is a different watch with no ready lines — it must not set N.
      const rosterMatch = /^Watching (\d+) packages \(src→dist\): (.+)$/.exec(text);
      if (rosterMatch) {
        expected = Number(rosterMatch[1]);
        roster = rosterMatch[2].split(',').map((name) => name.trim());
        return;
      }

      const readyMatch = /^\[([^\]]+)\].*'prepare-package': Ready for changes!$/.exec(text);
      if (readyMatch) {
        reported.add(readyMatch[1].trim());
      }
    },
    isReady() {
      return expected !== null && reported.size >= expected;
    },
    pending() {
      return roster.filter((name) => !reported.has(name));
    },
  };
}

/**
 * Readiness for a watch this process did NOT start: its first prepare, or a vendor
 * propagation pass, may be purging a dist right now. With no child stdout to read,
 * both are read from outside: its tee'd log and the propagation marker. The log is
 * believed only when its header pid IS the lock owner's. Never rejects: 'exit' is
 * a watch that died while we waited, 'timeout' is WATCH_READY_TIMEOUT_MS.
 * @param {object} options
 * @param {string} options.monorepoRoot - Monorepo root path.
 * @param {number} options.pid - The running watch's pid (the lock owner).
 * @param {object} [options.logger] - Logger with log (silent when omitted); warnings carry the watch's own tag.
 * @returns {Promise<'ready'|'exit'|'timeout'>}
 */
function awaitRunningWatchReady(options) {
  const { monorepoRoot, pid, logger } = options;

  let fd;
  try {
    fd = fs.openSync(path.join(monorepoRoot, WATCH_LOG), 'r');
  } catch (e) {
    // No log to read (a CI run skips the tee) — a boot never pays the timeout
    // for a file that does not exist.
    return Promise.resolve('ready');
  }

  let tracker = createWatchReadyTracker();
  let headerPid = null;
  let offset = 0;
  let carry = '';
  const drain = () => {
    const size = fs.fstatSync(fd).size;
    // A relaunch truncates the log — re-read the new one from its header, and
    // keep nothing the old file said: a fresh tracker, and headerPid back to
    // null ("no header read yet"), so the new log's own header is what decides
    // whether any of this belongs to the watch this boot waits on.
    if (size < offset) {
      offset = 0;
      carry = '';
      tracker = createWatchReadyTracker();
      headerPid = null;
    }
    if (size === offset) {
      return;
    }

    const buffer = Buffer.alloc(size - offset);
    // readSync may return short — advance by what was READ, never by the size
    // stat'd above, or the gap becomes garbage bytes appended to carry.
    const read = fs.readSync(fd, buffer, 0, buffer.length, offset);
    offset += read;
    carry += buffer.toString('utf8', 0, read);
    const lines = carry.split('\n');
    carry = lines.pop();
    for (const line of lines) {
      const header = WATCH_LOG_HEADER.exec(line.trim());
      if (header) {
        headerPid = Number(header[1]);
      }
      tracker.push(line);
    }
  };
  const settled = () => tracker.isReady() && !vendorPropagationActive(monorepoRoot);

  drain();
  if (headerPid !== pid) {
    fs.closeSync(fd);
    logger && logger.log(`Monorepo watch (pid ${pid}) writes no log this boot can read — booting without a readiness wait`);
    return Promise.resolve('ready');
  }
  if (settled()) {
    fs.closeSync(fd);
    return Promise.resolve('ready');
  }

  const stragglers = tracker.pending();
  logger && logger.log(`Monorepo watch (pid ${pid}) is mid-prepare${stragglers.length > 0 ? ` (${stragglers.join(', ')})` : ''} — waiting for it to land`);
  // Warnings carry the watch's own identity, the way the spawned branch's do —
  // a caller's logger is only guaranteed to have log().
  const watchLogger = new Logger('watch');

  return new Promise((resolve) => {
    // Deliberately NOT unref'd: while the gate holds, this wait is the only
    // thing the boot is doing, and an unref'd timer would let the process fall
    // out from under it.
    const poll = setInterval(() => {
      drain();
      // Checked BEFORE the verdict: once the header names another pid, every line
      // belongs to a different watch, so the gate settles as for a watch that died,
      // never 'ready' off another's lines. No pid yet is nothing to judge: a
      // relaunch truncates the log and writes its header in two steps.
      if (headerPid !== null && headerPid !== pid) {
        watchLogger.warn(`Watch (pid ${pid}) no longer owns its log (now written by pid ${headerPid}) — continuing anyway`);
        finish('exit');
        return;
      }
      if (settled()) {
        finish('ready');
        return;
      }
      try {
        process.kill(pid, 0);
      } catch (e) {
        // The watch died mid-wait — that pass is never landing, and the boot's
        // own freshness sweep already ruled on the dists.
        watchLogger.warn(`Watch (pid ${pid}) exited before its prepare landed — continuing anyway`);
        finish('exit');
      }
    }, WATCH_LOG_POLL_MS);
    const timer = setTimeout(() => {
      const pendingNames = tracker.pending();
      watchLogger.warn(`Watch still preparing after ${WATCH_READY_TIMEOUT_MS / 1000}s${pendingNames.length > 0 ? ` (${pendingNames.join(', ')})` : ''} — continuing anyway`);
      finish('timeout');
    }, WATCH_READY_TIMEOUT_MS);

    // Declared after the timers it clears — every path that calls it runs on a
    // later tick, so the bindings are live by then.
    const finish = (outcome) => {
      clearInterval(poll);
      clearTimeout(timer);
      fs.closeSync(fd);
      resolve(outcome);
    };
  });
}

/**
 * Start the monorepo's src→dist watch (`npm start` at its root), unless one is running: the watch
 * script holds a lock. It ends with the command that started it. Its first pass rewrites every dist,
 * and `ready`, for a caller that loads them, is that pass's end: 'ready' once every package reported,
 * 'exit' for a watch that ended first, 'timeout' after WATCH_READY_TIMEOUT_MS, the stragglers named.
 * It never rejects, and a watch found running answers the same three from its log.
 * @param {object} options - `monorepoRoot`, its path, beside:
 * @param {object} [options.logger] - Logger with log (silent when omitted).
 * @param {object} [options.stop] - The command's hearStop.
 * @param {object} [options.env] - The environment npm runs in and is found on (default: process.env).
 * @returns {{alreadyRunning: boolean, pid: number|null, child: object|null, ready: Promise<'ready'|'exit'|'timeout'>}}
 */
function startMonorepoWatch(options) {
  const { monorepoRoot, logger, stop, env = process.env } = options;

  const livePid = readLiveWatchPid(monorepoRoot);
  if (livePid) {
    logger && logger.log(`Monorepo watch already running (pid ${livePid}) — leaving it be`);
    return { alreadyRunning: true, pid: livePid, child: null, ready: awaitRunningWatchReady({ monorepoRoot, pid: livePid, logger }) };
  }

  const { child, closed } = startProgram('npm', ['start'], { cwd: monorepoRoot, stdio: ['ignore', 'pipe', 'pipe'], ownGroup: true, stop, env });
  // Forwarded child output keeps its OWN identity — these lines come from the
  // monorepo watch, not from whatever command spawned it, so they stamp
  // `[@omega.js/<host>:watch]` instead of borrowing the caller's logger.
  const watchLogger = new Logger('watch');
  const forward = (stream) => {
    stream.setEncoding('utf8');
    stream.on('data', (chunk) => {
      for (const line of chunk.split('\n')) {
        if (line.trim()) {
          watchLogger.log(line);
        }
      }
    });
  };
  forward(child.stdout);
  forward(child.stderr);

  const tracker = createWatchReadyTracker();
  let settleReady;
  const ready = new Promise((resolve) => {
    settleReady = resolve;
  });
  const readyTimer = setTimeout(() => {
    const stragglers = tracker.pending();
    watchLogger.warn(`Initial prepare still running after ${WATCH_READY_TIMEOUT_MS / 1000}s${stragglers.length > 0 ? ` (${stragglers.join(', ')})` : ''} — continuing anyway`);
    settleReady('timeout');
  }, WATCH_READY_TIMEOUT_MS);
  // Never the reason a process stays alive: the watch child already holds the
  // loop open for as long as the session wants it.
  readyTimer.unref();

  // Its OWN line buffering, beside the forwarding above: readiness matches a
  // line's tail and a chunk boundary can split one. A smeared LOG line is
  // cosmetic, where a missed ready line would hold a boot for the full timeout.
  let pending = '';
  child.stdout.on('data', (chunk) => {
    pending += chunk;
    const lines = pending.split('\n');
    pending = lines.pop();
    lines.forEach((line) => tracker.push(line));
    if (tracker.isReady()) {
      clearTimeout(readyTimer);
      settleReady('ready');
    }
  });

  // A watch that dies before it reports — a lost lock race, a spawn that never
  // ran — has no pass left to wait for, so its exit settles the wait instead of
  // parking a boot on the full timeout.
  const gone = () => {
    clearTimeout(readyTimer);
    settleReady('exit');
  };
  child.on('exit', gone);
  closed.catch((error) => {
    watchLogger.warn(`Watch did not start: ${error.message}`);
    gone();
  });

  logger && logger.log(`Monorepo watch started (pid ${child.pid}) — src→dist rebuilds are live`);

  return { alreadyRunning: false, pid: child.pid, child, ready };
}

/**
 * Re-run `npm run prepare` in the dependents that vendor a changed shared package:
 * their own prepare:watch sees only their OWN src, so a shared edit would strand
 * them on stale vendored code. A failed prepare is logged and stops nothing.
 * @param {object} options - `log` (silent when omitted) and `debounceMs`, the quiet window before a pass (default 400).
 * @param {string} options.packagesDir - The monorepo's packages/ directory.
 * @param {string[]} options.packages - Vendorable package dir names to watch (missing src/ dirs are skipped).
 * @param {Array<{name: string, dir: string}>} options.dependents - Packages eligible for re-prepare.
 * @param {function} [options.runPrepare] - (dependent) => Promise; defaults to spawning `npm run prepare` in dependent.dir.
 * @returns {{watched: string[], poke: function, close: function}} poke(name) injects a change without the fs (test seam).
 */
function startVendorPropagation(options) {
  const { packagesDir, packages, dependents, log = () => {}, debounceMs = 400 } = options;

  // This prepare takes the dependent's heal lock for the child's whole life:
  // it writes the same dist a booting CLI's heal rebuilds, so the two must
  // never run at once. The wait is async — the watcher keeps serving its other
  // watches while a peer's prepare finishes.
  const runPrepare = options.runPrepare || (async (dependent) => {
    const release = await acquireHealLock(dependent.dir);
    const { child, closed } = startProgram('npm', ['run', 'prepare'], { cwd: dependent.dir, stdio: ['ignore', 'pipe', 'pipe'], ownGroup: true });

    // Quiet on success: the output is surfaced only when the prepare fails
    let output = '';
    child.stdout.on('data', (chunk) => { output += chunk; });
    child.stderr.on('data', (chunk) => { output += chunk; });

    try {
      const { code } = await closed;
      log(code === 0 ? `re-prepared ${dependent.name}` : `prepare exited ${code} in ${dependent.name}:\n${output.trim()}`);
    } catch (error) {
      log(`prepare failed to spawn in ${dependent.name}: ${error.message}`);
    } finally {
      release();
    }
  });

  // The monorepo root by construction: packagesDir IS <root>/packages, so the
  // marker lands beside the watch lock, where a booting brand looks for it.
  const markerPath = path.join(path.dirname(packagesDir), VENDOR_PROPAGATION_LOCK);
  const holdMarker = () => {
    writeJson(markerPath, { pid: process.pid, startedAt: new Date().toISOString() });
  };
  const releaseMarker = () => fs.rmSync(markerPath, { force: true });

  let timer = null;
  let running = false;
  let pending = false;
  let closed = false;
  const dirty = new Set();

  const pass = async () => {
    try {
      running = true;
      // A pass DELETES each dependent's dist before recopying it: the marker tells
      // a booting brand to wait, and its pid means a watch killed mid-pass leaves
      // nothing a later boot honors. Held INSIDE the try, so no throw can leave the
      // flag or the marker up.
      holdMarker();
      do {
        pending = false;
        const changed = [...dirty];
        dirty.clear();

        // A spurious trigger with nothing dirty (fs watchers can replay stale
        // events under load) is a no-op, never a full re-prepare
        if (changed.length === 0) {
          continue;
        }

        // Scope: skip dependents whose dist/vendor embeds none of the changed
        // packages (a missing vendor tree means not-yet-prepared — always run)
        const affected = dependents.filter((dependent) => {
          const vendorRoot = path.join(dependent.dir, 'dist', 'vendor');
          return !fs.existsSync(vendorRoot)
            || changed.some((name) => fs.existsSync(path.join(vendorRoot, name)));
        });
        const skipped = dependents.length - affected.length;
        log(`${changed.join(', ')} changed — re-preparing ${affected.map((d) => d.name).join(', ') || '(none)'}${skipped > 0 ? ` (${skipped} unaffected)` : ''}`);

        if (closed) {
          break;
        }
        await Promise.all(affected.map((dependent) =>
          Promise.resolve()
            .then(() => runPrepare(dependent))
            .catch((error) => log(`prepare failed in ${dependent.name}: ${error.message}`))
        ));
      } while (pending && !closed);
    } finally {
      releaseMarker();
      running = false;
    }
  };

  const trigger = () => {
    if (closed) {
      return;
    }
    if (running) {
      pending = true;
      return;
    }
    // Floated on purpose, and un-caught on purpose: prepare failures are
    // already handled per-dependent, so a rejection here means the marker
    // machinery itself broke — a watch that cannot say "a purge is in flight"
    // crashes loudly rather than purge dists behind a gate no boot can see.
    pass();
  };

  const onSourceEvent = (name) => {
    if (closed) {
      return;
    }
    dirty.add(name);
    clearTimeout(timer);
    timer = setTimeout(trigger, debounceMs);
  };

  const watchers = [];
  const watched = [];
  for (const name of packages) {
    const srcDir = path.join(packagesDir, name, 'src');
    if (!fs.existsSync(srcDir)) {
      continue;
    }

    watchers.push(fs.watch(srcDir, { recursive: true }, () => onSourceEvent(name)));
    watched.push(name);
  }

  return {
    watched,
    poke: onSourceEvent,
    close: () => {
      closed = true;
      clearTimeout(timer);
      watchers.forEach((watcher) => watcher.close());
    },
  };
}

// The vendorable private packages folded into framework dists. Hardcoded here
// because this module must stay stdlib-only — tools/vendor.js
// VENDORABLE_PACKAGES is the SSOT (a devkit test pins the two lists equal).
const FRESHNESS_VENDORABLES = ['devkit', 'config', 'account', 'template-kit', 'analytics', 'monitoring'];

// Directory names the freshness scan never descends into.
const FRESHNESS_SKIP_DIRS = new Set(['node_modules', '.temp', 'dist']);

// Dist paths prepare generates with no src counterpart, so their presence is never
// "a src file was deleted": the vendor hook's copies (dist/vendor/**) and nothing
// else, so a dist/docs or dist/package.json IS a leftover. A host's declared
// `omega.vendorAssets` destinations join per package (see allowedDistExtras).
const DIST_EXTRAS = ['vendor'];

// The one dist subtree the orphan scan skips entirely: a package's self-tests SEED
// runtime state into it (backend's fixture project). Nothing in it can shadow a
// consumer require, and the exemption survives a crashed run where a teardown would
// not. Files there WITH a src counterpart still age.
const DIST_FIXTURE_STATE = 'test/fixtures/';

// The per-package heal mutex (mkdir-as-mutex, owner pid inside) — .omega/ is
// gitignored monorepo-wide, so the lock never dirties a package.
const HEAL_LOCK = path.join('.omega', 'heal.lock');
// A prepare legitimately holds the lock for minutes, so the loser waits long
// and only ever proceeds unlocked as a last resort — a heal must never fail
// over its own bookkeeping.
const HEAL_LOCK_WAIT_MS = 120000;
const HEAL_LOCK_POLL_MS = 50;
// Grace for the window between mkdir and the owner file landing: a lock with no
// readable owner is only abandoned once it is older than this.
const HEAL_LOCK_ORPHAN_MS = 5000;

// Bounded grace for an in-flight watcher copy before the boot heals anyway.
const WATCH_GRACE_MS = 2000;
const WATCH_POLL_MS = 100;

/**
 * Newest mtime (ms) of any file or directory under dir, recursive — skipping
 * node_modules/.temp/dist and never following symlinks. Directory mtimes are
 * counted too, so a deletion (which touches only the parent dir) still reads
 * as a change. Missing dir → 0.
 * @param {string} dir - Directory to scan.
 * @returns {number} Newest mtimeMs, or 0 when nothing exists.
 */
function newestMtimeUnder(dir) {
  let newest = 0;
  const queue = [dir];

  while (queue.length > 0) {
    const current = queue.pop();
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
      newest = Math.max(newest, fs.statSync(current).mtimeMs);
    } catch (e) {
      continue;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) {
        continue;
      }
      const abs = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (!FRESHNESS_SKIP_DIRS.has(entry.name)) {
          queue.push(abs);
        }
        continue;
      }
      if (entry.isFile()) {
        try {
          newest = Math.max(newest, fs.statSync(abs).mtimeMs);
        } catch (e) {
          // Raced deletion — skip
        }
      }
    }
  }

  return newest;
}

/**
 * Newest mtime (ms) of a path that may be a FILE or a directory — a declared
 * `omega.vendorAssets` entry names either shape. Missing path → 0.
 * @param {string} target - File or directory to measure.
 * @returns {number} Newest mtimeMs, or 0 when nothing exists.
 */
function newestMtimeOf(target) {
  let stat;
  try {
    stat = fs.statSync(target);
  } catch (e) {
    return 0;
  }

  return stat.isDirectory() ? newestMtimeUnder(target) : stat.mtimeMs;
}

/**
 * Every file under dir, keyed by its dir-relative POSIX path — skipping
 * node_modules/.temp/dist and never following symlinks (a framework dist can
 * carry a circular self-link fixture). Missing dir → empty map.
 * @param {string} dir - Directory to scan.
 * @returns {Map<string, number>} relative path → mtimeMs.
 */
function filesUnder(dir) {
  const files = new Map();
  const queue = [''];

  while (queue.length > 0) {
    const relative = queue.pop();
    let entries;
    try {
      entries = fs.readdirSync(path.join(dir, relative), { withFileTypes: true });
    } catch (e) {
      continue;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) {
        continue;
      }
      const child = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!FRESHNESS_SKIP_DIRS.has(entry.name)) {
          queue.push(child);
        }
        continue;
      }
      if (entry.isFile()) {
        try {
          files.set(child, fs.statSync(path.join(dir, child)).mtimeMs);
        } catch (e) {
          // Raced deletion — skip
        }
      }
    }
  }

  return files;
}

/**
 * The dist paths a prepare of THIS package generates without a src counterpart:
 * the standing set (`dist/vendor/**`) plus every `omega.vendorAssets`
 * destination the host declares (each is a dist-relative file or directory the
 * vendor hook copies from another package).
 * @param {object|null} pkg - The package's manifest.
 * @returns {string[]} Dist-relative POSIX paths (files or directory roots).
 */
function allowedDistExtras(pkg) {
  const declared = ((pkg && pkg.omega && pkg.omega.vendorAssets) || [])
    .map((entry) => entry && entry.to)
    .filter(Boolean)
    .map((to) => to.split(path.sep).join('/').replace(/^\.\//, '').replace(/\/+$/, ''));

  return DIST_EXTRAS.concat(declared);
}

/**
 * Per-file staleness evidence for a locally-linked package's dist. Never a
 * whole-tree newest-mtime compare: prepare's after-hook writes into dist too, so one
 * such write would read "fresh" over stale files.
 * @param {object} options
 * @param {string} options.srcDir - The package's src directory.
 * @param {string} options.distDir - The package's dist directory.
 * @param {object|null} options.pkg - The package's manifest.
 * @param {string} options.monorepoRoot - Monorepo root (only read when inMonorepo).
 * @param {boolean} options.inMonorepo - Whether the package lives in the monorepo.
 * @returns {string|null} The first piece of evidence, or null when fresh.
 */
function distStaleReason(options) {
  const { srcDir, distDir, pkg, monorepoRoot, inMonorepo } = options;

  if (!fs.existsSync(distDir)) {
    return 'dist/ is missing';
  }

  const srcFiles = filesUnder(srcDir);
  const distFiles = filesUnder(distDir);

  for (const [relative, mtime] of srcFiles) {
    const distMtime = distFiles.get(relative);
    if (distMtime === undefined) {
      return `dist/${relative} is missing`;
    }
    if (mtime > distMtime) {
      return `dist/${relative} is older than src/${relative}`;
    }
  }

  const expected = [DIST_FIXTURE_STATE, ...allowedDistExtras(pkg)];
  for (const relative of distFiles.keys()) {
    if (!srcFiles.has(relative) && !expected.some((dir) => isInside(dir, relative))) {
      return `dist/${relative} has no src counterpart (deleted source)`;
    }
  }

  if (inMonorepo) {
    for (const name of FRESHNESS_VENDORABLES) {
      const vendorDir = path.join(distDir, 'vendor', name);
      if (fs.existsSync(vendorDir)
        && newestMtimeUnder(path.join(monorepoRoot, 'packages', name, 'src')) > newestMtimeUnder(vendorDir)) {
        return `dist/vendor/${name} is older than packages/${name}/src`;
      }
    }

    // The declared assets the orphan scan above exempts need their own freshness
    // question, or an edit to web's core/ or themes/ would never make desktop or
    // extension stale. Only in the monorepo: a published install has no sibling
    // package to compare against.
    for (const entry of (pkg && pkg.omega && pkg.omega.vendorAssets) || []) {
      if (!entry || !entry.package || !entry.from || !entry.to) {
        continue; // Malformed — the vendor hook is the one that fails on it
      }
      if (!entry.package.startsWith('@omega.js/')) {
        continue; // Foreign scope — the short-name → packages/<name> mapping below only holds for ours
      }
      const sourceMtime = newestMtimeOf(path.join(monorepoRoot, 'packages', entry.package.split('/').pop(), entry.from));
      if (sourceMtime === 0) {
        // A wrong `from` (rename/typo) lands here too and stays silent — the
        // vendor hook's warning owns that mistake; returning stale instead
        // would loop a full prepare on every boot with nothing to fix it
        continue;
      }
      const destination = path.join(distDir, entry.to);
      if (!fs.existsSync(destination)) {
        return `dist/${entry.to} was never vendored from ${entry.package}'s ${entry.from}`;
      }
      if (sourceMtime > newestMtimeOf(destination)) {
        return `dist/${entry.to} is older than ${entry.package}'s ${entry.from}`;
      }
    }
  }

  return null;
}

/**
 * Whether a held heal lock can be stolen: its owner process is gone, or the
 * lock has no readable owner and is older than the mkdir→write grace (the
 * holder died mid-acquire).
 * @param {string} lockDir - The lock directory.
 * @returns {boolean}
 */
function healLockAbandoned(lockDir) {
  let pid;
  try {
    pid = JSON.parse(fs.readFileSync(path.join(lockDir, 'owner.json'), 'utf8')).pid;
  } catch (e) {
    try {
      return Date.now() - fs.statSync(lockDir).mtimeMs > HEAL_LOCK_ORPHAN_MS;
    } catch (statError) {
      return false; // Lock vanished — the caller's next mkdir wins it
    }
  }

  try {
    process.kill(pid, 0);
    return false;
  } catch (e) {
    // Only "no such process" means gone: EPERM is a LIVE process this user may
    // not signal, and stealing its lock would double the build it is running
    return e.code === 'ESRCH';
  }
}

/**
 * Make the lock's parent (`<package>/.omega`) — the one piece of bookkeeping
 * that must exist before any mkdir-as-mutex attempt.
 * @param {string} lockDir - The lock directory.
 * @returns {boolean} False when the dir is unmakeable (read-only fs, full
 *   disk) — the caller then proceeds unlocked rather than failing the heal.
 */
function ensureHealLockParent(lockDir) {
  try {
    fs.mkdirSync(path.dirname(lockDir), { recursive: true });
    return true;
  } catch (e) {
    return false;
  }
}

/**
 * ONE attempt at the mkdir-as-mutex, stealing an abandoned lock and retrying
 * once. Never throws: a heal must not fail over its own bookkeeping.
 * @param {string} lockDir - The lock directory.
 * @returns {boolean} Whether this process now holds the lock.
 */
function tryHealLock(lockDir) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      fs.mkdirSync(lockDir);
    } catch (e) {
      if (attempt === 0 && healLockAbandoned(lockDir)) {
        fs.rmSync(lockDir, { recursive: true, force: true });
        continue;
      }
      return false;
    }
    try {
      writeJson(path.join(lockDir, 'owner.json'), { pid: process.pid, startedAt: new Date().toISOString() });
    } catch (e) {
      // The owner file is liveness evidence, not the mutex itself — a lock
      // nobody can read is only abandoned after the orphan grace, which is
      // exactly the right answer for a holder that could not write it
    }
    return true;
  }

  return false;
}

/**
 * Release a held heal lock. Idempotent — a spawn that emits both 'error' and
 * 'exit' must never delete a lock a LATER process has since won.
 * @param {string} lockDir - The lock directory.
 * @returns {function} The release function.
 */
function healLockReleaser(lockDir) {
  let released = false;
  return () => {
    if (released) {
      return;
    }
    released = true;
    fs.rmSync(lockDir, { recursive: true, force: true });
  };
}

/**
 * Run fn under the package's cross-process heal lock, so two CLIs booting on
 * the same stale link produce ONE build. The loser waits for the winner (a
 * prepare can run for minutes), an abandoned lock is stolen, and a wait that
 * outlives the deadline proceeds unlocked rather than failing the boot.
 * @param {string} realDir - The package directory.
 * @param {function(): Promise<*>} fn - Critical section.
 * @returns {Promise<*>} fn's result.
 */
async function withHealLock(realDir, fn) {
  const release = await acquireHealLock(realDir);
  try {
    return await fn();
  } finally {
    release();
  }
}

/**
 * Take the heal lock WITHOUT blocking: the watch process takes it around its
 * own `npm run prepare`, and must keep serving its other watchers while a
 * peer's prepare finishes.
 * @param {string} realDir - The package directory.
 * @returns {Promise<function>} Resolves to a release function — always safe to
 *   call, including when the wait timed out and the caller proceeds unlocked.
 */
function acquireHealLock(realDir) {
  const lockDir = path.join(realDir, HEAL_LOCK);
  const unlocked = () => {};
  if (!ensureHealLockParent(lockDir)) {
    return Promise.resolve(unlocked);
  }

  const deadline = Date.now() + HEAL_LOCK_WAIT_MS;
  return new Promise((resolve) => {
    const attempt = () => {
      if (tryHealLock(lockDir)) {
        resolve(healLockReleaser(lockDir));
        return;
      }
      if (Date.now() >= deadline) {
        resolve(unlocked);
        return;
      }
      setTimeout(attempt, HEAL_LOCK_POLL_MS);
    };
    attempt();
  });
}

/**
 * The ONE node_modules walk: the first `node_modules/<name>` holding a
 * package.json, climbing from fromDir (Node's own order, so a hoisted copy is
 * found from a nested target). The entry as installed: a link stays a link,
 * for the callers that ask whether the install IS one.
 * @param {string} packageName - Package name (e.g. '@omega.js/web').
 * @param {string} fromDir - Directory to resolve from.
 * @returns {string|null} The installed package directory, or null when nothing is installed.
 */
function resolvePackageDir(packageName, fromDir) {
  for (let dir = path.resolve(fromDir); ; dir = path.dirname(dir)) {
    const candidate = path.join(dir, 'node_modules', packageName);
    if (fs.existsSync(path.join(candidate, 'package.json'))) {
      return candidate;
    }
    if (path.dirname(dir) === dir) {
      return null;
    }
  }
}

/**
 * Resolve a package's REAL on-disk directory as seen from fromDir, mirroring
 * Node resolution. require.resolve of '<name>/package.json' first (works when
 * the exports map exposes './package.json', as the backend's does), then the
 * resolvePackageDir walk (most framework maps expose no './package.json',
 * and a missing dist makes the '.' entry unresolvable: the stale case this exists for).
 * @param {string} packageName - Package name (e.g. '@omega.js/web').
 * @param {string} fromDir - Directory to resolve from.
 * @returns {string|null} Real package directory, or null when unresolvable.
 */
function resolvePackageRealDir(packageName, fromDir) {
  try {
    const req = createRequire(path.join(fromDir, 'package.json'));
    return fs.realpathSync(path.dirname(req.resolve(`${packageName}/package.json`)));
  } catch (e) {
    // Fall through to the manual walk
  }

  const installed = resolvePackageDir(packageName, fromDir);
  return installed && fs.realpathSync(installed);
}

/**
 * Whether a resolved directory is a SOURCE CHECKOUT rather than a registry
 * install: a real path still inside node_modules is installed, and an
 * unresolvable package is nothing at all.
 * @param {string|null} realDir - Resolved package directory.
 * @returns {boolean}
 */
function isLocalCheckout(realDir) {
  return Boolean(realDir) && !realDir.split(path.sep).includes('node_modules');
}

/**
 * Read a package's manifest.
 * @param {string} realDir - The package directory.
 * @returns {object|null} The manifest, or null when it is unreadable.
 */
function readPackageManifest(realDir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(realDir, 'package.json'), 'utf8'));
  } catch (e) {
    return null;
  }
}

// One watch-down warning per process, however many packages get checked.
let warnedWatchDown = false;

/**
 * Warn once that the monorepo's src→dist watch is not running: every framework
 * CLI boots through the freshness path, so all five surfaces get this for free.
 * The boot's own heal does not retire it: it is a boot-time repair of a
 * STALE dist, and this warning fires on a fresh one too, so the wording states
 * the standing deal rather than claiming a heal this boot may not have run.
 * @param {string} monorepoRoot - Monorepo root path.
 */
function warnWatchDown(monorepoRoot) {
  if (warnedWatchDown) {
    return;
  }
  warnedWatchDown = true;
  console.warn(`omega: the monorepo src→dist watch is not running: a stale linked dist is healed once at boot, but nothing rebuilds it as you edit — run \`npm start\` in ${monorepoRoot} for live rebuilds`);
}

/**
 * The loud stop for a monorepo-linked package whose dist is missing or stale
 * while its watch RUNS, the only way a 'stale-linked' result happens.
 * A consumer build does not fix it: that watch owns the build and is
 * mid-flight, so the build says what is unbuilt, where, and who is building it.
 * @param {object} result - A 'stale-linked' ensureFreshLocalDist result.
 * @returns {string} The multi-line message, stderr-bound.
 */
function staleLinkedMessage(result) {
  return [
    '',
    `omega: ${result.packageName} is linked into the omega monorepo and its dist is not built (${result.reason}).`,
    `omega: linked packages are read-only to consumer builds, so this build will not rebuild ${result.dir}.`,
    `omega: the monorepo watch (\`npm start\` in ${result.monorepoRoot}) is running but has not landed that build yet: give it a moment, then re-run this command.`,
    '',
  ].join('\n');
}

/**
 * The loud stop's sibling for a monorepo-linked package whose watch-down heal
 * FAILED. That heal was the dist's only chance (no watch is coming to
 * land the build), so continuing would serve code nobody built, the silent
 * fallback docs/shared/local-dev.md forbids. Say which prepare broke and where to run it by hand.
 * @param {object} result - A 'heal-failed' ensureFreshLocalDist result.
 * @returns {string} The multi-line message, stderr-bound.
 */
function healFailedMessage(result) {
  return [
    '',
    `omega: ${result.packageName} is linked into the omega monorepo with a stale dist (${result.reason}), and this boot's rebuild FAILED (${result.failure}).`,
    `omega: the monorepo watch is not running, so nothing else will build it — running on that dist would serve code nobody built.`,
    `omega: run \`npm run prepare\` in ${result.dir} by hand, fix what it reports, then re-run this command (or start the watch: \`npm start\` in ${result.monorepoRoot}).`,
    '',
  ].join('\n');
}

/**
 * Leave the prepare gate wired on a package this process just prepared:
 * prepare-package rewrites `scripts.prepare` to its own UNGUARDED string, and the
 * prepare script's `finally` cannot restore it when the prepare is killed outright.
 * The guard's path is built at runtime, never a literal specifier: devkit's vendored
 * copies carry `src/` only, so a require of `tools/` would break the vendor walk.
 * @param {object} options
 * @param {string} options.monorepoRoot - The monorepo containing the package.
 * @param {string} options.packageDir - The package that was prepared.
 * @returns {boolean} Whether the manifest holds the gate now (true when the
 *   checkout carries no guard to enforce).
 */
function keepPrepareGuarded(options) {
  const { monorepoRoot, packageDir } = options;
  const guardPath = path.join(monorepoRoot, 'packages', 'devkit', 'tools', 'prepare-guard.js');
  if (!fs.existsSync(guardPath)) {
    return true;
  }

  return require(guardPath).ensureGuarded({ packageDir }).guarded;
}

/**
 * Rebuild a source checkout's dist that its src has moved past, under the package's heal lock; a
 * registry install is left alone. A monorepo link whose watch runs is that watch's to rebuild
 * ('stale-linked', after a short grace for a copy in flight), and with the watch down a rebuild
 * that fails is 'heal-failed': nothing else will land one. A plain checkout's is 'rebuild-failed',
 * and the boot goes on. A stop during the rebuild throws stopError's.
 * @param {{packageName: string, fromDir?: string, env?: object}} options - The package, where to resolve it
 *   from (the cwd), and the environment its switches are read from and a rebuild runs in (process.env).
 * @returns {Promise<{status: 'skipped'|'reexec-guard'|'registry'|'not-buildable'|'fresh'|'rebuilt'|'stale-linked'|'rebuild-failed'|'heal-failed', by?: 'self'|'watch'|'peer', packageName: string, dir?: string, reason?: string, failure?: string, monorepoRoot?: string}>}
 *   Every HEALED outcome is 'rebuilt', whoever `by` says built it: this process booted from the
 *   pre-heal dist and must re-exec.
 */
async function ensureFreshLocalDist(options) {
  const { packageName, fromDir = process.cwd(), env = process.env } = options;

  // Env seams: test/CI hatch, and the loop guard freshnessBoot sets on re-exec
  if (env.OMEGA_SKIP_FRESHNESS) {
    return { status: 'skipped', packageName };
  }
  if (env.OMEGA_FRESH_REEXEC) {
    return { status: 'reexec-guard', packageName };
  }

  const realDir = resolvePackageRealDir(packageName, fromDir);
  if (!isLocalCheckout(realDir)) {
    // Unresolvable (bootstrap dir, nothing installed) or a real registry
    // install — either way there is no local source checkout to freshen
    return { status: 'registry', packageName, dir: realDir || undefined };
  }

  const pkg = readPackageManifest(realDir);
  const srcDir = path.join(realDir, 'src');
  if (!fs.existsSync(srcDir) || !(pkg && pkg.scripts && pkg.scripts.prepare)) {
    return { status: 'not-buildable', packageName, dir: realDir };
  }

  const distDir = path.join(realDir, 'dist');
  const monorepoRoot = path.dirname(path.dirname(realDir));
  const inMonorepo = isMonorepoRoot(monorepoRoot);
  const watchPid = inMonorepo ? readLiveWatchPid(monorepoRoot) : null;

  // Liveness: a monorepo-linked CLI booting with no watch running still heals
  // itself below, but src→dist propagation is only as live as this boot — say
  // so once, loudly, instead of letting a dead watcher go unnoticed for a day
  if (inMonorepo && !watchPid) {
    warnWatchDown(monorepoRoot);
  }

  const staleness = () => distStaleReason({ srcDir, distDir, pkg, monorepoRoot, inMonorepo });
  let reason = staleness();
  if (!reason) {
    return { status: 'fresh', packageName, dir: realDir };
  }

  // A live watch owns the copy: give its in-flight write a bounded moment to
  // land, then heal anyway (blind trust of the lock hides a stale dist)
  if (watchPid) {
    const deadline = Date.now() + WATCH_GRACE_MS;
    while (Date.now() < deadline) {
      await delay(WATCH_POLL_MS);
      reason = staleness();
      if (!reason) {
        console.error(`\x1b[2momega: local ${packageName} dist was stale — the monorepo watch rebuilt it\x1b[0m`);
        return { status: 'rebuilt', by: 'watch', packageName, dir: realDir };
      }
    }
  }

  // Linked into the monorepo WITH its watch running: that watch owns this dist
  // and will land the build itself, so a consumer build stays out of it.
  // Report it and let the boot stop the invocation. Watch DOWN falls through to
  // the heal below: nothing else owns the rebuild then.
  if (inMonorepo && watchPid) {
    return { status: 'stale-linked', packageName, dir: realDir, reason, monorepoRoot };
  }

  return withHealLock(realDir, async () => {
    // The lock loser arrives after the winner's prepare: re-check instead of
    // building again — running twice equals running once. Still a HEAL, so it
    // re-execs like any other: this process's modules came from the stale dist
    reason = staleness();
    if (!reason) {
      return { status: 'rebuilt', by: 'peer', packageName, dir: realDir };
    }

    console.error(`omega: local ${packageName} dist is stale (${reason}) — rebuilding…`);
    // The rebuild's output goes to stderr, so a `--reporter=json` stdout stays one document.
    const { code, stopped } = await startProgram('npm', ['run', 'prepare'], {
      cwd: realDir, env,
      stdio: ['inherit', 2, 'inherit'],
      shell: process.platform === 'win32',
    }).closed.catch((error) => ({ code: error.message, stopped: null }));

    // Whatever that prepare did, it does not get to leave the gate off
    const guarded = inMonorepo ? keepPrepareGuarded({ monorepoRoot, packageDir: realDir }) : true;
    if (stopped !== null) throw stopError(stopped);

    if (code !== 0) {
      const failure = `npm run prepare exited ${code}`;
      if (inMonorepo) {
        // The watch is down (a live one never reaches this heal), so this
        // prepare was the dist's only chance, so the boot stops on it
        return { status: 'heal-failed', packageName, dir: realDir, reason, failure, monorepoRoot };
      }
      console.warn(`omega: rebuild failed (${failure} in ${realDir}) — continuing on the stale dist`);
      return { status: 'rebuild-failed', packageName, dir: realDir };
    }

    // A prepare that ended with the gate off hands a consumer install the
    // ungated prepare door back, so a heal that could not put it back is a FAILED heal like any
    // other: the boot stops on it rather than running on an ungated package.
    if (!guarded) {
      return {
        status: 'heal-failed',
        packageName,
        dir: realDir,
        reason,
        failure: 'npm run prepare did not put the guarded script back in scripts.prepare',
        monorepoRoot,
      };
    }

    return { status: 'rebuilt', by: 'self', packageName, dir: realDir };
  });
}

/**
 * The ordered list of packages ONE boot checks: the CLI host plus every
 * `@omega.js/*` RUNTIME dependency reachable from it through local checkouts
 * (web's bundle carries `@omega.js/client`'s dist verbatim). A registry install
 * stays on the list but its own deps do not: no local source under it can go stale.
 * DEPS FIRST, host LAST, so a host prepare sees the freshened artifacts.
 * @param {object} options
 * @param {string} options.packageName - The CLI host package.
 * @param {string} [options.fromDir] - Resolution origin (default process.cwd()).
 * @returns {Array<{packageName: string, fromDir: string}>} ensureFreshLocalDist arguments, in check order.
 */
function freshnessCheckList(options) {
  const { packageName, fromDir = process.cwd() } = options;
  const list = [];
  const visited = new Set();

  const walk = (name, origin) => {
    if (visited.has(name)) {
      return; // A cycle or a diamond — one check per package either way
    }
    visited.add(name);

    const realDir = resolvePackageRealDir(name, origin);
    if (isLocalCheckout(realDir)) {
      const dependencies = (readPackageManifest(realDir) || {}).dependencies || {};
      for (const dep of Object.keys(dependencies)) {
        if (dep.startsWith(SCOPE)) {
          walk(dep, realDir);
        }
      }
    }

    list.push({ packageName: name, fromDir: origin });
  };

  walk(packageName, fromDir);
  return list;
}

// One freshness scan per process per module instance — a dispatcher hop that
// re-enters the SAME framework's run() must not scan (or rebuild) twice.
let freshnessBootRan = false;

/**
 * ensureFreshLocalDist for a CLI's boot, which awaits it first: the host package and its whole
 * `@omega.js/*` runtime closure, deps first. A rebuild anywhere in it, whoever built it, leaves this
 * process on the stale dist, so the same invocation is started again, once (OMEGA_FRESH_REEXEC guards
 * the loop), and this process ends with its code: the promise it answers then never settles. A dist
 * nobody built ('stale-linked', a failed heal) prints why and exits 1 before the verb runs. A
 * read-only invocation (`isReadOnlyVerb`) skips the check: it leaves every file as it was.
 * @param {object} options - Same as ensureFreshLocalDist (packageName = the host).
 * @returns {Promise<{status: string, by?: string, packageName: string, dir?: string}>} The host's result.
 */
async function freshnessBoot({ env = process.env, ...options }) {
  if (isReadOnlyVerb(process.argv.slice(2))) {
    return { status: 'read-only', packageName: options.packageName };
  }
  if (freshnessBootRan) {
    return { status: 'already-checked', packageName: options.packageName };
  }
  freshnessBootRan = true;

  // The whole list runs even after a heal: a dep rebuild can leave its
  // dependents stale in turn, and the re-exec below covers them all at once
  let result = null;
  let healed = false;
  for (const entry of freshnessCheckList(options)) {
    // A stop during a rebuild ends the command here: no verb runs on a half-built dist
    const entryResult = await ensureFreshLocalDist({ ...entry, env }).catch((error) => {
      if (error.stopped) process.exit(error.exitCode);
      throw error;
    });
    if (entryResult.status === 'stale-linked') {
      console.error(staleLinkedMessage(entryResult));
      process.exit(1);
    }
    if (entryResult.status === 'heal-failed') {
      console.error(healFailedMessage(entryResult));
      process.exit(1);
    }
    healed = healed || entryResult.status === 'rebuilt';
    if (entry.packageName === options.packageName) {
      result = entryResult; // The host is last — its result is the boot's
    }
  }

  if (!healed) {
    return result;
  }

  return startProgram(process.execPath, process.argv.slice(1), {
    stdio: 'inherit',
    env: { ...env, OMEGA_FRESH_REEXEC: '1' },
  }).closed.then(({ code }) => process.exit(code));
}

/**
 * ONE freshness pass ahead of a fan-out: a rebuild purges a dist before it recopies it, so two lanes
 * that each checked themselves could load one mid-purge, which the heal lock does not cover. One check
 * per package directory, deps first. Nothing is started again, since no lane has loaded this code yet,
 * so the re-exec guard is lifted for the pass. A 'stale-linked' or 'heal-failed' package is printed
 * and returned, for the caller to stop the boot on before any lane starts.
 * @param {{hosts?: Array<{packageName: string, fromDir: string}>, env?: object}} options - Per lane, its framework and where
 *   it resolves from; and `env`, as ensureFreshLocalDist takes it, which the guard is lifted on.
 * @returns {Promise<{checked: object[], healed: string[], staleLinked: object[], healFailed: object[], failed: string[]}>}
 *   Every result in check order, then the packages by outcome; `failed` are the plain checkouts that went on.
 */
async function freshnessSweep(options) {
  const { hosts = [], env = process.env } = options;

  const entries = [];
  const seen = new Set();
  for (const host of hosts) {
    for (const entry of freshnessCheckList(host)) {
      // The resolved dir is the identity — the same package reached from two
      // targets is ONE dist. Unresolvable entries keep their own key so
      // ensureFreshLocalDist still gets to classify them.
      const key = resolvePackageRealDir(entry.packageName, entry.fromDir) || `${entry.packageName}\u0000${entry.fromDir}`;
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      entries.push(entry);
    }
  }

  const priorReexec = env.OMEGA_FRESH_REEXEC;
  delete env.OMEGA_FRESH_REEXEC;

  const checked = [];
  try {
    for (const entry of entries) {
      checked.push(await ensureFreshLocalDist({ ...entry, env }));
    }
  } finally {
    if (priorReexec !== undefined) {
      env.OMEGA_FRESH_REEXEC = priorReexec;
    }
  }

  const staleLinked = checked.filter((result) => result.status === 'stale-linked');
  for (const result of staleLinked) {
    console.error(staleLinkedMessage(result));
  }

  const healFailed = checked.filter((result) => result.status === 'heal-failed');
  for (const result of healFailed) {
    console.error(healFailedMessage(result));
  }

  return {
    checked,
    healed: checked.filter((result) => result.status === 'rebuilt').map((result) => result.packageName),
    staleLinked,
    healFailed,
    failed: checked.filter((result) => result.status === 'rebuild-failed').map((result) => result.packageName),
  };
}

// Exports
module.exports = {
  DEFAULT_MONOREPO,
  WATCH_LOCK,
  WATCH_LOG,
  VENDOR_PROPAGATION_LOCK,
  HEAL_LOCK,
  isMonorepoRoot,
  resolveMonorepoRoot,
  packageDir,
  findInstallRoot,
  discoverTargets,
  frameworkPackagesOf,
  resolvePackageDir,
  resolvePackageRealDir,
  isLocalCheckout,
  linkLocalPackages,
  restoreRegistrySpecs,
  resolveLinkedMonorepo,
  createWatchReadyTracker,
  awaitRunningWatchReady,
  startMonorepoWatch,
  startVendorPropagation,
  vendorPropagationActive,
  readLiveWatchPid,
  acquireWatchLock,
  releaseWatchLock,
  FRESHNESS_VENDORABLES,
  ensureFreshLocalDist,
  freshnessCheckList,
  freshnessBoot,
  freshnessSweep,
};
