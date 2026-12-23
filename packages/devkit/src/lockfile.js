/**
 * lockfile: regenerate an install root's OWN package-lock.json, around three
 * things a plain `npm install` gets wrong:
 *   - in a directory that is a WORKSPACE of an outer root (an in-repo brand), npm
 *     climbs and writes THAT root's lockfile; `--prefix` pins it to `root`;
 *   - npm KEEPS a locked link whose target's version satisfies a registry spec, so
 *     every @omega.js entry the deploy gate would refuse is dropped first;
 *   - npm honors a STALE path entry (a folder the lock names that is not on disk)
 *     and re-creates the links it declares, so those go first too.
 *
 * Transactional: a failed npm run writes the lock back byte for byte.
 */
const fs = require('fs');
const path = require('path');
const jetpack = require('fs-jetpack');

const { safeInstall } = require('./safe-install.js');
const { writeJson } = require('./write-json.js');
const { brandLockfileDrift, staleLockPaths } = require('./brand-version.js');
const { isInside } = require('./typed-path.js');
const { releaseAgeFlags } = require('./update.js');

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

/**
 * Regenerate `root`'s package-lock.json from its manifests, lock-only: no
 * scripts, no node_modules writes. A version the lock names stays; any other
 * is picked under the age limit of `omega update`.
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
  const original = jetpack.exists(lockPath) === 'file' ? jetpack.read(lockPath) : null;

  pruneLockfile({ root, log });

  if (log) log(`Regenerating ${path.basename(root)}/package-lock.json...`);

  // The REAL path: npm writes a link's `resolved` relative to the physical
  // directory, so a prefix spelled through an alias (macOS /var for
  // /private/var, a symlinked brand dir) reads those paths from the wrong place.
  const prefix = fs.realpathSync(root);

  try {
    await safeInstall(
      `npm install --package-lock-only --ignore-scripts --no-audit --no-fund ${releaseAgeFlags()} --prefix "${prefix}"`,
      { log: false, config: { cwd: prefix, stop }, env },
    );
  } catch (error) {
    if (original !== null) jetpack.write(lockPath, original);
    throw error;
  }
}

module.exports = { pruneLockfile, regenerateLockfile };
