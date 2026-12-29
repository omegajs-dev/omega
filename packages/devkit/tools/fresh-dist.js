/**
 * Brings `dist/` up to date ahead of a test run, so no build falls into the run: in the package it
 * is started in, or, at the repo's root, in every package whose `prepare` builds one. The root's
 * `pretest` and a package's `test` script start it. What is up to date is left untouched.
 *
 * It ends with 1 when a build failed, and when `npm start` runs and its watch, which owns the
 * builds then, has not landed one yet.
 *
 * Run: node packages/devkit/tools/fresh-dist.js
 */

// Libraries
const fs = require('node:fs');
const path = require('node:path');
const { freshnessSweep } = require('../src/local');
const { buildOf } = require('../src/dist-freshness');
const { isMonorepoRoot } = require('../src/monorepo-root');
const { syncDocs, HOST_PACKAGE } = require('./vendor-docs');

/**
 * The packages to look at from a folder, each with what `buildOf` answers for it.
 * @param {string} dir - The repo's root, or a package.
 * @returns {Array<{ dir: string, build: object }>} None for a package that builds no dist.
 */
function packagesAt(dir) {
  const packages = path.join(dir, 'packages');
  const dirs = isMonorepoRoot(dir) ? fs.readdirSync(packages).map((name) => path.join(packages, name)) : [dir];

  return dirs.map((each) => ({ dir: each, build: buildOf(each) })).filter(({ build }) => build !== null);
}

/**
 * Build what is behind its source, a package ahead of the ones that depend on it, then bring the
 * manager's docs up to date, which no build check looks at.
 * @param {string} dir - The repo's root, or a package.
 * @returns {Promise<number>} The exit code.
 */
async function freshDist(dir) {
  const packages = packagesAt(dir);
  const hosts = packages.map((each) => ({ packageName: each.build.pkg.name, fromDir: each.dir }));

  const { checked, staleLinked, healFailed, failed } = await freshnessSweep({ hosts });
  // A folder npm has not linked yet reads as an install from the registry, so nothing looked at its source
  const unlinked = checked.filter(({ status, packageName }) => status === 'registry' && hosts.some((host) => host.packageName === packageName));
  unlinked.forEach(({ packageName }) => console.error(`omega: ${packageName} is not linked into node_modules: run npm install at the repo's root`));

  const behind = [...staleLinked, ...healFailed, ...unlinked].map(({ packageName }) => packageName).concat(failed);
  if (behind.length > 0) {
    console.error(`omega: no fresh dist for ${behind.join(', ')} (see above), so the run ends here`);
    return 1;
  }

  const manager = packages.find(({ build }) => build.pkg.name === `@omega.js/${HOST_PACKAGE}`);
  if (manager) syncDocs({ monorepoRoot: manager.build.monorepoRoot, packageDir: manager.dir });
  return 0;
}

freshDist(process.cwd()).then((code) => { process.exitCode = code; }, (error) => {
  // A stop during a build: its code is the whole answer
  if (error.stopped) process.exit(error.exitCode);
  throw error;
});
