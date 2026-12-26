/**
 * lockfile: regenerate an install root's OWN package-lock.json, around three
 * things a plain `npm install` gets wrong:
 *   - in a directory that is a WORKSPACE of an outer root (an in-repo brand), npm
 *     climbs and writes THAT root's lockfile; `--prefix` pins it to `root`;
 *   - npm KEEPS a locked link whose target's version satisfies a registry spec, so
 *     every @omega.js entry the deploy gate would refuse is dropped first;
 *   - npm honors a STALE path entry (a folder the lock names that is not on disk)
 *     and re-creates the links it declares, so those go first too.
 * A failed npm run puts the lock back, unless somebody saved one meanwhile. `inheritLock` starts the
 * lock of a folder that has none, out of the one above it; `movedVersions` tells what npm changed.
 */
const fs = require('fs');
const path = require('path');
const jetpack = require('fs-jetpack');

const { safeInstall } = require('./safe-install.js');
const { writeJson } = require('./write-json.js');
const { putBackFile, textOf } = require('./put-back.js');
const { brandLockfileDrift, readLock, staleLockPaths } = require('./brand-version.js');
const { askedBy, isManifest, packageFrom, partOf } = require('./lock-layout.js');
const { isInside } = require('./typed-path.js');

/** A lock path equal to base, or nested beneath it: a lock spells both from its root, not the cwd. */
const under = (root, value, base) => isInside(path.resolve(root, base), path.resolve(root, value));

/**
 * Drop every stale path entry (`staleLockPaths`), everything nested under it,
 * and every `node_modules/` entry whose `resolved` points into it.
 *
 * @param {object} lock - The parsed lock (mutated).
 * @param {string} root - The install root the keys are relative to.
 * @returns {string[]} The stale paths dropped (the outermost of each tree).
 */
function dropStalePaths(lock, root) {
  const stale = staleLockPaths({ root, packages: lock.packages });
  const outermost = stale.filter((key) => !stale.some((other) => other !== key && under(root, key, other)));

  for (const [key, entry] of Object.entries(lock.packages)) {
    const pointsInto = entry && typeof entry.resolved === 'string' && outermost.some((base) => under(root, entry.resolved, base));
    if (outermost.some((base) => under(root, key, base)) || pointsInto) delete lock.packages[key];
  }

  return outermost;
}

/**
 * Drop every lock entry `drift` names, plus a dropped link's target entry and
 * everything nested under it (the checkout's own dependencies).
 *
 * @param {object} lock - The parsed lock (mutated).
 * @param {Array<{ key: string|null, entry: object|undefined }>} drift - What the gate refused.
 * @param {string} root - The install root the keys are relative to.
 * @returns {string[]} The names whose entries were dropped.
 */
function dropDrift(lock, drift, root) {
  const dropped = [];

  for (const { name, key, entry } of drift) {
    // An absent entry has nothing to drop (npm adds it from the manifest), and
    // one inside a stale path is already gone with it.
    if (!key || !lock.packages[key]) continue;

    delete lock.packages[key];
    dropped.push(name);

    if (entry.link && entry.resolved) {
      for (const other of Object.keys(lock.packages)) {
        if (under(root, other, entry.resolved)) delete lock.packages[other];
      }
    }
  }

  return dropped;
}

/**
 * Prune `root`'s package-lock.json in place: the stale path entries, then the
 * @omega.js entries the deploy gate refuses. The lock-only regeneration runs it
 * first, and so does `omega i live` before its tree install, since that
 * install honors the lock's old links just the same.
 *
 * @param {object} options
 * @param {string} options.root - The install root whose lock is pruned.
 * @param {function} [options.log] - Line sink (silent when omitted).
 * @returns {void}
 */
function pruneLockfile({ root, log }) {
  const { lockPath, lock, drift } = brandLockfileDrift({ root });

  // No lock, or one without a `packages` map, has no entry to prune.
  if (!lock || !lock.packages) return;

  const pruned = dropStalePaths(lock, root);
  const dropped = dropDrift(lock, drift, root);

  if (pruned.length || dropped.length) {
    writeJson(lockPath, lock);
  }
  if (log && pruned.length) log(`Pruned the lock entries of folders no longer on disk (${pruned.join(', ')}) so npm stops honoring what they declare`);
  if (log && dropped.length) log(`Dropped the stale lock entries of ${dropped.join(', ')} so npm resolves them from the manifests`);
}

/** A folder below another as that one's lock spells it. */
const lockPathOf = (from, root) => path.relative(from, root).split(path.sep).join('/');

/**
 * Write `root`'s package-lock.json as its part of the lock in `from`, a folder above it
 * (`lock-layout.js`): what `root/package.json` depends on, each at the version the lock names.
 * A link is left out: it leads out of the folder. No lock in `from` writes nothing.
 *
 * @param {object} options
 * @param {string} options.root - The folder that gets a lock.
 * @param {string} options.from - The folder whose lock names the versions.
 * @returns {void}
 */
function inheritLock({ root, from }) {
  const { lock } = readLock(from);
  if (!lock?.packages) return;

  const { lockfileVersion, packages } = lock;
  const { name, version, dependencies, optionalDependencies } = jetpack.read(path.join(root, 'package.json'), 'json');
  const manifest = { name, version, dependencies, optionalDependencies };
  const part = partOf({ packages, at: lockPathOf(from, root), needs: askedBy(manifest).needs });

  writeJson(path.join(root, 'package-lock.json'), {
    name,
    version,
    lockfileVersion,
    requires: true,
    packages: Object.fromEntries([...part].map(([place, key]) => [place, place ? packages[key] : manifest])),
  });
}

/**
 * Where `root`'s lock and the one it started from part: each package that finds another version of
 * something than it finds in the older lock, from what `root` and each workspace member of it needs down.
 * A package the older lock does not name is new, and a packed one is another by its nature: neither is
 * part of the answer.
 *
 * @param {object} options
 * @param {string} options.root - The folder whose lock npm wrote.
 * @param {string} options.from - The folder whose lock it started from: one above it, or `root` itself.
 * @param {object|null} [options.lock] - The older lock, where the one in `from` is written over by now.
 * @returns {Array<{ name: string, locked: string, picked: string }>} Each move once.
 */
function movedVersions({ root, from, lock = readLock(from).lock }) {
  const before = lock?.packages || {};
  const after = readLock(root).lock?.packages || {};
  const at = lockPathOf(from, root);
  const moved = new Map();
  const pairs = new Map(Object.keys(after).filter(isManifest)
    .map((place) => [place, { place, key: [at, place].filter(Boolean).join('/') }]));

  for (const { place, key } of pairs.values()) {
    // An install takes the dev dependencies of a manifest too, the only entry that has any
    const { devDependencies, dependencies, ...entry } = after[place];
    const { needs, peers } = askedBy({ ...entry, dependencies: { ...devDependencies, ...dependencies } });

    for (const name of [...needs, ...peers.filter((peer) => !peer.optional).map((peer) => peer.name)]) {
      const now = packageFrom(after, place, name);
      const then = packageFrom(before, key, name);
      if (!now || !then) continue;

      const [locked, picked] = [before[then].version, after[now].version];
      if (locked === picked) pairs.set(`${now} ${then}`, { place: now, key: then });
      else if (!after[now].resolved?.startsWith('file:')) moved.set(`${name} ${locked} ${picked}`, { name, locked, picked });
    }
  }

  return [...moved.values()];
}

/**
 * Regenerate `root`'s package-lock.json from its manifests, lock-only: no
 * scripts, no node_modules writes. A version the lock names stays.
 *
 * @param {object} options
 * @param {string} options.root - The install root whose lock is regenerated.
 * @param {function} [options.log] - Line sink (silent when omitted).
 * @param {object} [options.stop] - The hearStop of the run this is one step of.
 * @param {object} [options.env] - The environment npm runs in and is found on (default: process.env).
 * @returns {Promise<void>}
 */
async function regenerateLockfile({ root, log, stop, env = process.env }) {
  const lockPath = path.join(root, 'package-lock.json');
  const original = textOf(lockPath);

  pruneLockfile({ root, log });
  const pruned = textOf(lockPath);

  if (log) log(`Regenerating ${path.basename(root)}/package-lock.json...`);

  // The REAL path: npm writes a link's `resolved` relative to the physical
  // directory, so a prefix spelled through an alias (macOS /var for
  // /private/var, a symlinked brand dir) reads those paths from the wrong place.
  const prefix = fs.realpathSync(root);

  try {
    await safeInstall(
      `npm install --package-lock-only --ignore-scripts --no-audit --no-fund --prefix "${prefix}"`,
      { log: false, config: { cwd: prefix, stop }, env },
    );
  } catch (error) {
    // npm writes a lock last of all, so a text that is neither of the two is somebody's own
    const isBack = putBackFile(lockPath, { original, isOurs: (held) => held === pruned });
    if (!isBack && log) log(`${path.basename(root)}/package-lock.json was saved while npm ran, so it stays as it is now.`);
    throw error;
  }
}

module.exports = { inheritLock, movedVersions, pruneLockfile, regenerateLockfile };
