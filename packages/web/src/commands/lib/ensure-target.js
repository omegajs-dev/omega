/**
 * ensure-target: the LOCAL, idempotent scaffold every verb runs first, so every
 * verb heals the tree on the way past. It guarantees:
 *
 *   scaffold defaults    the framework tree (marker merges, the AGENTS.md
 *                        builder, the omega.json5 seed, the CI workflow)
 *   package.json         the omega verb scripts + the license
 *   node pins            .nvmrc + devEngines, in a project used alone
 *
 * Copy-if-missing, marker-merge or write-if-changed: nothing is clobbered, and
 * nothing needing the network runs here (secrets publish in deploy-precheck.js).
 */
const path = require('node:path');
const jetpack = require('fs-jetpack');
const { scaffoldDefaults } = require('../../scaffold.js');
const { ensureStandaloneNodePins } = require('@omega.js/devkit/node-pins');
const { assertScaffoldable } = require('@omega.js/devkit/scaffold-guard');
const { nudgeFunctionAddresses } = require('@omega.js/devkit/function-addresses');
const { writeJson } = require('@omega.js/devkit/write-json');
const { projectScripts } = require('@omega.js/devkit/verb-scripts');
const { PACKAGE_JSON } = require('../../utils/package-root.js');

// package.json scripts every consumer gets: the verb scripts the verb table
// derives for this framework (`start` included), with any manifest
// `projectScripts` merged over them. The manager's workspace walk derives the
// same set to heal a fresh target before any verb has run.
const PROJECT_SCRIPTS = projectScripts(PACKAGE_JSON);

/**
 * Sync the consumer manifest's omega scripts + license (the license seeded only
 * when the manifest states none). A manifest that already says all of it is not
 * rewritten (identical content is not a write).
 *
 * @param {string} projectDir - The target root.
 * @param {{ changed: string[] }} result - Collector.
 */
function scaffoldPackageJson(projectDir, result) {
  const manifestPath = path.join(projectDir, 'package.json');
  const exists = jetpack.exists(manifestPath);
  const manifest = exists
    ? JSON.parse(jetpack.read(manifestPath))
    : { name: path.basename(projectDir), version: '1.0.0', private: true };

  const before = JSON.stringify(manifest);
  manifest.scripts = { ...manifest.scripts, ...PROJECT_SCRIPTS };
  // The license every OMEGA target states when it states none of its own:
  // UNLICENSED is
  // npm's word for closed-source commercial code. A brand's own license stands.
  manifest.license = manifest.license || 'UNLICENSED';

  if (JSON.stringify(manifest) === before && exists) return;

  writeJson(manifestPath, manifest);
  result.changed.push('package.json (scripts + license)');
}

/**
 * Make the target whole: idempotent, offline, and quiet when there is
 * nothing to do.
 *
 * @param {object} [options]
 * @param {string} [options.projectDir] - The target root (default: cwd).
 * @param {function} [options.log] - Line logger (silent by default), as `warn` is for warnings.
 * @param {object} [options.env] - The environment the scaffold composes in (default: process.env).
 * @returns {{ written: string[], merged: string[], changed: string[] }}
 *   Target-relative paths per outcome, empty on a no-op run.
 */
function ensureTarget(options) {
  options = options || {};
  const projectDir = options.projectDir || process.cwd();
  const log = options.log || (() => {});
  const warn = options.warn || (() => {});
  const { env = process.env } = options;
  const result = { written: [], merged: [], changed: [] };

  // The framework's own tree is not a consumer target. Running the framework's
  // suite from packages/web puts the framework at the cwd, and a verb that
  // scaffolds unconditionally would scatter the consumer defaults through the
  // package. Refuse, quietly: this is a normal state, not a broken one.
  if (jetpack.read(path.join(projectDir, 'package.json'), 'json')?.name === PACKAGE_JSON.name) {
    return result;
  }

  // A workspace ROOT is not a target either, and unlike the case above, landing
  // there is an accident (a verb run from the wrong cwd), so it fails LOUD.
  assertScaffoldable(projectDir);

  // ---- Scaffold defaults (copy-if-missing + marker merges)
  const scaffolded = scaffoldDefaults({
    outputDir: projectDir,
    env,
    logger: { log: () => {}, warn, error: warn },
  });
  result.written.push(...scaffolded.written);
  result.merged.push(...scaffolded.merged);

  // ---- Sync package.json scripts
  scaffoldPackageJson(projectDir, result);

  // ---- Pin the toolchain Node at a project root of its own
  ensureStandaloneNodePins(projectDir, { type: 'web', changed: result.changed, env });

  // ---- Name each call to a function's raw address, which goes around Cloudflare
  nudgeFunctionAddresses({ root: projectDir, warn });

  for (const [label, files] of [['Created', result.written], ['Merged', result.merged], ['Synced', result.changed]]) {
    if (files.length > 0) log(`${label} ${files.join(', ')}`);
  }

  return result;
}

module.exports = { ensureTarget, PROJECT_SCRIPTS };
