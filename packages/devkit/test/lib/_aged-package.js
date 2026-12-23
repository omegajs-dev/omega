/**
 * What a suite that runs real npm hands the loopback registry: a package whose
 * versions carry publish days counted back from now, with a tarball behind them,
 * and the env of an npm that reads that registry alone.
 */
const fs = require('node:fs');
const path = require('node:path');
const { mkTmp, runOk, writeTree } = require('@omega.js/devkit/test');

/**
 * A publish time <daysAgo> whole days before this run.
 * @param {number} daysAgo
 * @returns {string} An ISO date
 */
const day = (daysAgo) => new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000).toISOString();

/**
 * A package as `startRegistry` takes one, its last version tagged `latest`. Every version
 * serves one tarball, so an installed version is read from npm's lock, never from the copy.
 * @param {string} name
 * @param {Object<string, number>} ages - Each version, oldest first, to its age in days
 * @returns {{latest: string, versions: string[], time: Object<string, string>, tarball: Buffer}}
 */
function agedPackage(name, ages) {
  const versions = Object.keys(ages);
  const latest = versions.at(-1);
  const source = writeTree({ 'package.json': JSON.stringify({ name, version: latest }) }, 'aged-package-');
  const tarball = runOk('npm', ['pack', '--silent'], { cwd: source }).trim().split('\n').pop();
  return {
    latest,
    versions,
    time: Object.fromEntries(versions.map((version) => [version, day(ages[version])])),
    tarball: fs.readFileSync(path.join(source, tarball)),
  };
}

/**
 * The env of an npm that reads <registry>, on a cache of its own.
 * @param {{env: object}} registry - What `startRegistry` answered
 * @returns {object}
 */
const npmEnv = (registry) => ({ ...registry.env, npm_config_cache: mkTmp('npm-cache-'), npm_config_update_notifier: 'false' });

module.exports = { day, agedPackage, npmEnv };
