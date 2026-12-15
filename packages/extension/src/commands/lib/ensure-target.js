/**
 * ensure-target: the LOCAL, idempotent scaffold every verb runs, the gulp
 * `defaults` task included. The manifest edits come first, before anything can
 * throw. The defaults tree is the gulp task's scaffoldDefaults, the ONE scaffold
 * implementation, and the bare-require nudge is docs/shared/local-dev.md's.
 * Framework freshness needs the network, so it is a deploy precheck
 * (deploy-precheck.js), never a step here.
 */
const path = require('path');
const jetpack = require('fs-jetpack');
const version = require('wonderful-version');
const build = require('../../build.js');
const { ensurePeerDependencies, readProject } = require('./dependencies.js');
const { assertScaffoldable } = require('@omega.js/devkit/scaffold-guard');
const { nudgeBareRequires } = require('@omega.js/devkit/bare-requires');
const { projectScripts } = require('@omega.js/devkit/verb-scripts');
const { writeJson, formatJson } = require('@omega.js/devkit/write-json');
const { listingId, deriveFirefoxId, listingConfigPath } = require('../../lib/listings.js');

const logger = build.logger('ensure-target');
const package = build.getPackage('main');

/**
 * Sync the consumer manifest: the omega verb scripts, the npm-private latch
 * (extensions are never published to npm) and the license the store listing
 * declares (#884, seeded only when the manifest states none). Identical content is not a write
 * (#572) — it matters more since #675, because this runs on EVERY verb.
 */
function setupScripts(projectDir, result) {
  projectDir = projectDir || build.getRootPath('project');
  result = result || { changed: [] };

  const project = readProject(projectDir);

  // The verb table's scripts for this framework, the manifest's declarations over them
  project.scripts = { ...project.scripts, ...projectScripts(package) };

  // Ensure the project is private (extensions should never be published to npm)
  project.private = true;

  // Only when the manifest states none: the license is the brand's call.
  // UNLICENSED is npm's word for closed-source code, and the Firefox lane maps
  // it to AMO's `all-rights-reserved` when it creates the store listing.
  project.license = project.license || 'UNLICENSED';

  // Save the project, and only when its bytes differ
  const projectPath = path.join(projectDir, 'package.json');

  if (jetpack.read(projectPath) === formatJson(project)) {
    return;
  }

  writeJson(projectPath, project);
  result.changed.push('package.json (scripts + private + license)');
}

/**
 * Pin the Firefox add-on id into the brand config. AMO adopts the packaged
 * manifest's gecko id as the add-on guid, so it must stay STABLE after the
 * first upload, while the `brand.url` it is derived from is free to change.
 *
 * It lives in the scaffold, not the deploy precheck: a brand-root deploy runs
 * every ensureTarget BEFORE its one snapshot push and each precheck after it,
 * so a write in the precheck would miss the snapshot.
 */
function pinFirefoxListingId(projectDir, result, log, { env }) {
  const { findBrandRoot, hasOmegaConfig, loadConfig, targetNameFromDir, writeConfigValues } = require('@omega.js/config');

  // A project with no config at all (a fresh dir) has no brand facts to derive from.
  if (!hasOmegaConfig(projectDir)) {
    return;
  }

  // Addressed at the TARGET, not the cwd: the brand-root fan-out calls this
  // in-process from the brand root. The ambient environment is right here: the
  // id is one value for every environment, and it is written to the BASE layer.
  const { config } = loadConfig(projectDir, 'extension', { environment: build.getEnvironment({ env }), env });

  // A declared id is the brand's word, and nothing here second-guesses it.
  if (listingId(config, 'firefox')) {
    return;
  }

  const id = deriveFirefoxId(config);

  // Nothing to derive from: the package task is where that fails loudly, as today.
  if (!id) {
    return;
  }

  const configDir = findBrandRoot(projectDir) || projectDir;
  const configPath = listingConfigPath(targetNameFromDir(projectDir) || 'extension', 'firefox');
  const report = writeConfigValues(configDir, { [configPath]: id });

  if (!report.changed) {
    return;
  }

  result.changed.push(path.relative(projectDir, report.path));
  log(`Pinned ${configPath} = ${id} (the Firefox add-on id must stay stable after the first upload)`);
}

/**
 * The framework's pinned runtime is a FLOOR here. The verdict rides `warn`, the
 * way web's and desktop's checks report theirs: a scaffold is the one pass the
 * brand-root deploy fan-out runs in-process on every target, so a shell one
 * minor behind must reach the developer as a warning rather than end the run.
 */
function ensureNodeVersion(log, warn) {
  const installedVersion = version.clean(process.version);
  const requiredVersion = version.clean(package.omega.nodeRuntime);
  const isUpToDate = version.is(installedVersion, '>=', requiredVersion);

  log(`Checking if Node.js is up to date (${logger.format.bold(installedVersion)} >= ${logger.format.bold(requiredVersion)}): ${isUpToDate ? logger.format.green('Yes') : logger.format.red('No')}`);

  if (!isUpToDate) {
    warn(`Node ${installedVersion} is older than the framework's pinned runtime (v${requiredVersion}): run \`nvm use\` before the next build`);
  }
}

/**
 * The framework must BE a dependency of the target: everything below it reads
 * the installed version. A `file:` spec is no finding of its own
 * ([#891](https://github.com/Omega-JS-Stack/omega/issues/891)): the deploy
 * snapshot packs every locally linked package into the mirror it pushes, so a
 * local install is exactly what the deploy is built for.
 */
function checkLocality(projectDir) {
  const project = readProject(projectDir);
  const installedVersion = project.devDependencies[package.name] || project.dependencies[package.name];

  if (!installedVersion) {
    throw new Error(`No installed version of ${package.name} found in dependencies or devDependencies.`);
  }
}

/**
 * Make the target whole — idempotent, offline, and quiet when there is
 * nothing to do.
 *
 * @param {object} [options]
 * @param {string} [options.projectDir] - The target root (default: cwd).
 * @param {function} [options.log] - Line logger (silent by default).
 * @param {function} [options.warn] - Warning logger (silent by default).
 * @param {object} [options.env] - The environment the install runs in and the config resolves by (default: process.env).
 * @returns {Promise<{ written: string[], merged: string[], changed: string[] }>}
 *   Target-relative paths per outcome — empty on a no-op run.
 */
async function ensureTarget(options) {
  options = options || {};
  const projectDir = options.projectDir || build.getRootPath('project');
  const log = options.log || (() => {});
  const warn = options.warn || (() => {});
  const { env = process.env } = options;
  const result = { written: [], merged: [], changed: [] };

  // The framework's own tree is not a consumer target: scaffolding here would
  // install the peer deps into the framework and scatter the consumer defaults
  // through it. Quiet, because its own suite runs from this folder.
  if (readProject(projectDir).name === package.name) {
    return result;
  }

  // A workspace ROOT is not a target either — and unlike the case above, landing
  // there is an accident (a verb run from the wrong cwd), so it fails LOUD (#699).
  assertScaffoldable(projectDir);

  setupScripts(projectDir, result);
  pinFirefoxListingId(projectDir, result, log, { env });
  ensureNodeVersion(log, warn);

  await ensurePeerDependencies({ projectDir, package, log, warn, env });

  // The consumer interior — the SAME engine run the build's defaults task
  // performs (friction #13). Required lazily: that task requires this module
  // back, and only one of the two can win at load time.
  const { scaffoldDefaults } = require('../../gulp/tasks/defaults.js');
  const applied = scaffoldDefaults({ outputDir: projectDir, env });
  if (applied) {
    result.written.push(...applied.written);
    result.merged.push(...applied.merged);
  }

  checkLocality(projectDir);

  // Consumer hooks run under plain node outside the bundle, so a framework
  // dependency they never declared resolves only by hoisting: name both fixes.
  nudgeBareRequires({
    root: projectDir,
    srcDir: 'hooks',
    frameworkRoot: build.getRootPath('main'),
    door: (name) => `extension.require('${name}') after import extension from '@omega.js/extension'`,
    warn,
  });

  for (const [label, files] of [['Created', result.written], ['Merged', result.merged], ['Synced', result.changed]]) {
    if (files.length > 0) log(`${label} ${files.join(', ')}`);
  }

  return result;
}

module.exports = { ensureTarget, setupScripts };
