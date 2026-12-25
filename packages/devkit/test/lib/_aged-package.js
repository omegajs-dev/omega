/**
 * What a suite that runs real npm hands the loopback registry: a package whose
 * versions carry publish days counted back from now, with a tarball behind them,
 * and the env of an npm that reads that registry and that user file alone.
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
 * The env of an npm that reads <registry>, on a cache and a user file of its own, so
 * no setting of the machine's `~/.npmrc` reaches it.
 * @param {{env: object}} registry - What `startRegistry` answered
 * @param {string} [npmrc] - What the user file holds
 * @returns {object}
 */
const npmEnv = (registry, npmrc = '') => ({
  ...registry.env,
  npm_config_userconfig: path.join(writeTree({ '.npmrc': npmrc }, 'npm-user-'), '.npmrc'),
  npm_config_cache: mkTmp('npm-cache-'),
  npm_config_update_notifier: 'false',
});

/** An npm command that reads no registry, run on a user file of its own; answers its last line. */
const askNpm = (args, options) => runOk('npm', args, { ...options, env: npmEnv(process) }).trim().split('\n').pop();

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
  const tarball = askNpm(['pack', '--silent'], { cwd: source });
  return {
    latest,
    versions,
    time: Object.fromEntries(versions.map((version) => [version, day(ages[version])])),
    tarball: fs.readFileSync(path.join(source, tarball)),
  };
}

/** `own` and `dep`, each with an old release and one a day old. */
const youngReleases = () => Object.fromEntries(['own', 'dep'].map((name) => [name, agedPackage(name, { '1.0.0': 60, '1.1.0': 1 })]));

/** The user file of a person whose npm waits 7 days, but for `own`. */
const WAITS_BUT_OWN = 'min-release-age=7\nmin-release-age-exclude=own\n';

/**
 * The `skip` value of a case where npm reads the user file's list, which 11.17 is the first to do.
 * @returns {string|false} The reason, naming this machine's npm, or false where it reads one
 */
function noExcludeList() {
  const version = askNpm(['--version']);
  const [major, minor] = version.split('.').map(Number);
  return (major < 11 || (major === 11 && minor < 17)) && `npm ${version} reads no min-release-age-exclude list`;
}

module.exports = { day, agedPackage, npmEnv, youngReleases, WAITS_BUT_OWN, noExcludeList };
