/**
 * A target's dependency checks, split by when they run:
 *
 *   ensurePeerDependencies  on every verb, from each framework's `ensureTarget`:
 *                           the target cannot build without them
 *   updateManager           in the deploy precheck: asks the npm registry whether
 *                           the framework itself is stale
 *
 * What differs per framework is data passed in: the peer-dep install-location map
 * and the framework's own `safeInstall`.
 */

const path = require('path');
const jetpack = require('fs-jetpack');
const version = require('wonderful-version');
const chalk = require('chalk').default;
const { getLatestVersion } = require('./npm-registry.js');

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

function install({ projectDir, project, log, safeInstall, pkg, ver, location, ignoreScripts, env }) {
  ver = ver === 'latest' || !ver ? 'latest' : version.clean(ver);

  const command = `npm install ${pkg}@${ver} ${location || '--save'}${ignoreScripts ? ' --ignore-scripts' : ''}`;
  log(`Installing: ${command}`);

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
 * skipped. A MAJOR gap installs nothing and prints the by-hand command, so no verb
 * moves a brand across a major silently.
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

    await install({ projectDir, project, log, safeInstall, pkg: dependency, ver, location, ignoreScripts: true, env });
  }
}

/**
 * Is the installed framework the latest published one? Hits the npm registry,
 * so it rides `omega deploy`'s network precheck, never a build.
 * @param {object} input
 * @param {string} input.projectDir - The target root.
 * @param {object} input.package - The framework manifest.
 * @param {function} input.log - Line logger.
 * @param {function} input.error - Error logger.
 * @param {function} input.safeInstall - The framework's install runner.
 * @param {boolean} [input.dryRun] - Say the version it would install, and install nothing.
 * @param {object} [input.env] - The environment npm's registry setting is read from and the install runs in (default: process.env).
 */
async function updateManager({ projectDir, package: frameworkPackage, log, error, safeInstall, dryRun, env = process.env }) {
  const project = readProject(projectDir);

  // Either section counts: the framework is a build-time dep,
  // but web/backend accept dependencies too; one rule everywhere.
  const installedVersion = project.devDependencies[frameworkPackage.name] || project.dependencies[frameworkPackage.name];

  if (!installedVersion) {
    throw new Error(`No installed version of ${frameworkPackage.name} found in dependencies or devDependencies.`);
  }

  const latestVersion = (await getLatestVersion(frameworkPackage.name, { env })) || '0.0.0';

  const isUpToDate = version.is(installedVersion, '>=', latestVersion);
  const levelDifference = version.levelDifference(installedVersion, latestVersion);

  logVersionCheck(log, frameworkPackage.name, installedVersion, latestVersion, isUpToDate);

  if (installedVersion.startsWith('file:')) {
    return;
  }

  if (!isUpToDate) {
    if (levelDifference === 'major' && installedVersion !== 'latest') {
      return error(`Major version difference detected. Please update to ${latestVersion} manually.`);
    }
    if (dryRun) {
      return log(`DRY RUN, would install: ${frameworkPackage.name}@${latestVersion}`);
    }
    await install({ projectDir, project, log, safeInstall, pkg: frameworkPackage.name, ver: latestVersion, env });
  }
}

module.exports = { readProject, ensurePeerDependencies, updateManager, logVersionCheck };
