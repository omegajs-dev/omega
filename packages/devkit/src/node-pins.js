/**
 * The ONE writer of the two root files that pin a project to its toolchain Node,
 * a brand root and a framework used alone alike: `.nvmrc`, which nvm and CI read,
 * and the root package.json's `devEngines.runtime`, which makes npm refuse any
 * other major. Nothing inside a brand target: both cover the folders below.
 */
const { join } = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const jetpack = require('fs-jetpack');
const { nodeVersions, resolveSeedMode } = require('@omega.js/config');
const { writeJson } = require('./write-json');

/**
 * Pin a project root to the `node.toolchain` its config resolves to. A file that
 * already says so is not rewritten; every other key of the manifest stays.
 *
 * @param {string} root - Absolute project root.
 * @param {object} [options]
 * @param {string} [options.type] - The framework of a project used alone; omitted = a brand root.
 * @param {object} [options.env] - The environment the config resolves in (default: process.env).
 * @param {boolean} [options.dryRun] - The same answer, nothing written.
 * @returns {string[]} The names of the files it changed, empty when none.
 */
function ensureNodePins(root, { type, env = process.env, dryRun = false } = {}) {
  const { toolchain } = nodeVersions(root, type, { env });
  const changed = [];

  const nvmrc = `v${toolchain}\n`;
  if (jetpack.read(join(root, '.nvmrc')) !== nvmrc) {
    if (!dryRun) jetpack.write(join(root, '.nvmrc'), nvmrc);
    changed.push('.nvmrc');
  }

  const manifest = jetpack.read(join(root, 'package.json'), 'json');
  const runtime = { name: 'node', version: `^${toolchain}` };
  if (!isDeepStrictEqual(manifest.devEngines?.runtime, runtime)) {
    if (!dryRun) writeJson(join(root, 'package.json'), { ...manifest, devEngines: { ...manifest.devEngines, runtime } });
    changed.push('package.json');
  }

  return changed;
}

/**
 * The pins of a framework used alone, which every `ensureTarget` calls after its
 * manifest step. A brand target gets none: the manager's workspace walk pins its root.
 *
 * @param {string} projectDir - The target root.
 * @param {object} options
 * @param {string} options.type - The framework, whose target entry counts.
 * @param {string[]} options.changed - The run's list of changed files. Each file it changes
 *   joins the list, unless a line there already names it (`package.json (scripts)`).
 * @param {object} [options.env] - The environment the config resolves in (default: process.env).
 * @returns {void}
 */
function ensureStandaloneNodePins(projectDir, { type, changed, env }) {
  if (!resolveSeedMode(projectDir).standalone) return;

  const named = changed.map((line) => line.split(' ')[0]);
  changed.push(...ensureNodePins(projectDir, { type, env }).filter((file) => !named.includes(file)));
}

module.exports = { ensureNodePins, ensureStandaloneNodePins };
