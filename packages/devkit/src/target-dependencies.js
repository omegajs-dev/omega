/**
 * A target's peer dependencies, which it cannot build without: checked on every verb,
 * from each framework's `ensureTarget`. What differs per framework is data passed in:
 * the install-location map and the framework's own `safeInstall`.
 */

const path = require('path');
const jetpack = require('fs-jetpack');
const version = require('wonderful-version');
const chalk = require('chalk').default;
const { saveFlag } = require('./update.js');

/**
 * The consumer manifest at `projectDir`, its two dependency sections normalized.
 *
 * @param {string} projectDir - The target root.
 * @returns {object} The manifest, with `dependencies`/`devDependencies` always objects.
 */
function readProject(projectDir) {
  const project = jetpack.read(path.join(projectDir, 'package.json'), 'json') || {};
  project.dependencies = project.dependencies || {};
  project.devDependencies = project.devDependencies || {};
  return project;
}

function logVersionCheck(log, name, installedVersion, latestVersion, isUpToDate) {
  // A `file:` spec is the local-link era's answer — always current by definition.
  if (installedVersion && installedVersion.startsWith('file:')) {
    isUpToDate = true;
  }

  const installedLabel = installedVersion || '(none)';
  const latestLabel = latestVersion || '(unknown)';
  const status = isUpToDate ? chalk.green('Yes') : chalk.red('No');

  log(`Checking if ${name} is up to date (${chalk.bold(installedLabel)} >= ${chalk.bold(latestLabel)}): ${status}`);
}

/**
 * Whether a dependency spec names a version at all.
 *
 * @param {string} [spec] - A package.json dependency spec.
 * @returns {boolean} False when absent, `latest`, `*` or a `file:` link.
 */
function isVersionSpec(spec) {
  return !!spec && spec !== 'latest' && spec !== '*' && !spec.startsWith('file:');
}

function install({ projectDir, project, log, safeInstall, pkg, ver, location, spec, env }) {
  ver = ver === 'latest' || !ver ? 'latest' : version.clean(ver);

  const command = `npm install ${pkg}@${ver} ${location || '--save'} --ignore-scripts${saveFlag(pkg, spec)}`;
  log(`Installing: ${pkg}@${ver}`);

  // The target, never the process cwd: a brand-root fan-out scaffolds targets in-process.
  return safeInstall(command, { log: true, config: { cwd: projectDir }, env })
    .then(() => {
      const projectUpdated = readProject(projectDir);
      project.dependencies = projectUpdated.dependencies;
      project.devDependencies = projectUpdated.devDependencies;
      log(`Installed: ${pkg} ${ver}`);
    });
}

/**
 * Install any peer dependency the target is missing or behind on, lifecycle scripts
 * skipped, each saved in the shape its manifest held. A MAJOR gap installs nothing and
 * prints the by-hand command, so no verb moves a brand across a major silently.
 * @param {object} input - `projectDir`, the target root, and `log`, a line logger.
 * @param {object} input.package - The framework manifest (its peerDependencies).
 * @param {function} input.warn - Warning logger (the major-gap refusal).
 * @param {Object<string, string>} [input.dependencyMap] - Per-dep install location (`'dev'` = --save-dev).
 * @param {function} input.safeInstall - The framework's install runner.
 * @param {object} [input.env] - The environment the install runs in (default: process.env).
 */
async function ensurePeerDependencies({ projectDir, package: frameworkPackage, log, warn, dependencyMap, safeInstall, env = process.env }) {
  const project = readProject(projectDir);
  const requiredPeerDependencies = frameworkPackage.peerDependencies || {};
  const map = dependencyMap || {};

  for (const [dependency, rawVer] of Object.entries(requiredPeerDependencies)) {
    const installedSpec = project.dependencies[dependency] || project.devDependencies[dependency];
    const projectDependencyVersion = version.clean(installedSpec);
    const location = map[dependency] === 'dev' ? '--save-dev' : '';
    const isUpToDate = version.is(projectDependencyVersion, '>=', rawVer);

    const ver = version.clean(rawVer);

    logVersionCheck(log, dependency, projectDependencyVersion, ver, isUpToDate);

    if (isUpToDate) {
      continue;
    }

    // A spec that is no version (`latest`, `*`, a `file:` link), installed or
    // required, cleans to 0.0.0, which is no gap to measure: it installs as it
    // always did.
    if (isVersionSpec(installedSpec) && isVersionSpec(rawVer) && version.levelDifference(projectDependencyVersion, ver) === 'major') {
      warn(`${dependency} is a major version behind (${projectDependencyVersion} < ${ver}), so nothing was installed. Move it by hand: npm install ${dependency}@${ver}${location ? ` ${location}` : ''}`);
      continue;
    }

    await install({ projectDir, project, log, safeInstall, pkg: dependency, ver, location, spec: installedSpec, env });
  }
}

module.exports = { readProject, ensurePeerDependencies, logVersionCheck };
