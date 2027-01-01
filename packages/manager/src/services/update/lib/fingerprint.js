/**
 * Update fingerprints: the two input sets that decide whether a target still needs
 * its build, each hashed to one string from stat walks alone.
 *
 * - `files`: the target's own tree, less what a build writes, plus what it reads
 *   off the levels ABOVE it (config, .env, themes, the brandmark, a company's
 *   backend code): an edit there that left a target "converged" would serve
 *   stale output silently.
 * - `frameworks`: every declared `@omega.js/*` dependency's version, plus a sweep
 *   of its build output for a LOCAL LINK, whose version stands still.
 */
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const jetpack = require('fs-jetpack');
const { resolvePackageDir } = require('@omega.js/devkit/local');

// Never part of a target's input set: installed deps (node_modules), build
// output (dist), run logs (logs), and the machinery `omega build` / `omega
// dev` / firebase write beside the sources (.temp, .omega, .cache, .firebase).
const EXCLUDED_DIRS = new Set(['node_modules', 'dist', 'logs', '.temp', '.omega', '.cache', '.firebase', '.git']);

/**
 * Hash a directory tree by path + size + mtime. Entries are walked in name
 * order so the digest is machine-independent; anything that is neither a
 * plain file nor a directory (symlinks, sockets) is skipped, as are debug
 * logs and .DS_Store — churn that says nothing about the sources.
 *
 * @param {string} dir - Directory to sweep.
 * @returns {string|null} Hex digest, or null when the directory doesn't exist.
 */
function sweep(dir) {
  if (!jetpack.exists(dir)) {
    return null;
  }

  const hash = createHash('sha1');

  const walk = (current, prefix) => {
    const entries = fs.readdirSync(current, { withFileTypes: true })
      .sort((a, b) => (a.name < b.name ? -1 : 1));

    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (!EXCLUDED_DIRS.has(entry.name)) {
          walk(path.join(current, entry.name), `${prefix}${entry.name}/`);
        }
        continue;
      }

      if (!entry.isFile() || entry.name.endsWith('.log') || entry.name === '.DS_Store') {
        continue;
      }

      const stat = fs.statSync(path.join(current, entry.name));
      hash.update(`${prefix}${entry.name}:${stat.size}:${stat.mtimeMs}\n`);
    }
  };

  walk(dir, '');
  return hash.digest('hex');
}

/**
 * Hash the installed identity of every `@omega.js/*` package the target declares.
 *
 * @param {string} targetPath - The target root.
 * @returns {string} Hex digest.
 */
function frameworkFingerprint(targetPath) {
  const pkg = jetpack.read(path.join(targetPath, 'package.json'), 'json');
  const declared = Object.keys({ ...pkg?.dependencies, ...pkg?.devDependencies })
    .filter((name) => name.startsWith('@omega.js/'))
    .sort();

  const parts = declared.map((name) => {
    // The LINK path, not its real one: a symlinked install is what earns the dist sweep
    const dir = resolvePackageDir(name, targetPath);
    if (!dir) {
      return `${name}@missing`;
    }

    const version = jetpack.read(path.join(dir, 'package.json'), 'json')?.version || 'unknown';
    if (!fs.lstatSync(dir).isSymbolicLink()) {
      return `${name}@${version}`;
    }

    // A local link resolves into the monorepo: the version never moves there,
    // so the link target's build output is what actually changes under the target.
    const target = fs.realpathSync(dir);
    return `${name}@${version}#${sweep(path.join(target, 'dist')) || 'no-dist'}`;
  });

  return createHash('sha1').update(parts.join('\n')).digest('hex');
}

/**
 * The pair of fingerprints cached per target. Chain entries are labelled, not
 * path-keyed, so the digest survives a brand directory move; an absent file
 * hashes as absent, so growing a .env later dirties it like an edit.
 * @param {string} targetPath - The target root.
 * @param {Array<{ label: string, file: string }>} [chainFiles] - What the build reads
 *   off the levels above the target tree; a `file` that is a folder is swept whole.
 * @returns {{ files: string, frameworks: string }}
 */
function fingerprintTarget(targetPath, chainFiles = []) {
  const chain = chainFiles.map(({ label, file }) => {
    const stat = fs.statSync(file, { throwIfNoEntry: false });
    if (!stat) return `${label}:absent`;
    return stat.isDirectory() ? `${label}:${sweep(file)}` : `${label}:${stat.size}:${stat.mtimeMs}`;
  });

  const files = createHash('sha1')
    .update([sweep(targetPath) || 'missing', ...chain].join('\n'))
    .digest('hex');

  return {
    files,
    frameworks: frameworkFingerprint(targetPath),
  };
}

module.exports = { fingerprintTarget, sweep, EXCLUDED_DIRS };
