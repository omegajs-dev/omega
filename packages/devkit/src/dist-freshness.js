/**
 * dist-freshness: whether the dist of a package checkout is behind its source, file by file. The
 * boot check in `local.js` rebuilds one that is, and the pack step of a deploy asks before it does.
 * Stdlib plus its siblings: it runs at every CLI boot. The contract: docs/shared/local-dev.md.
 */

// Libraries
const fs = require('node:fs');
const path = require('node:path');
const { isMonorepoRoot } = require('./monorepo-root');
const { isInside } = require('./typed-path');

// Constants
// The vendorable private packages folded into framework dists. Hardcoded here
// because this module must stay stdlib-only: tools/vendor.js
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

/**
 * Newest mtime (ms) of any file or directory under dir, recursive, skipping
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
          // Raced deletion: skip
        }
      }
    }
  }

  return newest;
}

/**
 * Newest mtime (ms) of a path that may be a FILE or a directory: a declared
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
 * Every file under dir, keyed by its dir-relative POSIX path, skipping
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
          // Raced deletion: skip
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
 * @param {object} build - What buildOf answered for the package.
 * @returns {string|null} The first piece of evidence, or null when fresh.
 */
function distStaleReason(build) {
  const { srcDir, distDir, pkg, monorepoRoot, inMonorepo } = build;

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
        continue; // Malformed: the vendor hook is the one that fails on it
      }
      if (!entry.package.startsWith('@omega.js/')) {
        continue; // Foreign scope: the short-name → packages/<name> mapping below only holds for ours
      }
      const sourceMtime = newestMtimeOf(path.join(monorepoRoot, 'packages', entry.package.split('/').pop(), entry.from));
      if (sourceMtime === 0) {
        // A wrong `from` (rename/typo) lands here too and stays silent: the
        // vendor hook's warning owns that mistake, and returning stale instead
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

/**
 * What the staleness check reads of a package whose `prepare` builds a dist out of `src/`.
 * @param {string} realDir - The package's real directory.
 * @returns {{ srcDir: string, distDir: string, pkg: object, monorepoRoot: string, inMonorepo: boolean }|null}
 *   Null for a package with no `src/` or no `prepare`. `monorepoRoot` means something only when `inMonorepo`.
 */
function buildOf(realDir) {
  const pkg = readPackageManifest(realDir);
  const srcDir = path.join(realDir, 'src');
  if (!fs.existsSync(srcDir) || !(pkg && pkg.scripts && pkg.scripts.prepare)) return null;

  const monorepoRoot = path.dirname(path.dirname(realDir));
  return { srcDir, distDir: path.join(realDir, 'dist'), pkg, monorepoRoot, inMonorepo: isMonorepoRoot(monorepoRoot) };
}

/**
 * Whether a package has a dist its source has not moved past, so nothing is left to build.
 * @param {string} packageDir - The package directory, or a link to it.
 * @returns {boolean} False too for a package that builds none.
 */
function isDistFresh(packageDir) {
  const build = buildOf(fs.realpathSync(packageDir));
  return build !== null && distStaleReason(build) === null;
}

module.exports = { FRESHNESS_VENDORABLES, readPackageManifest, buildOf, distStaleReason, isDistFresh };
