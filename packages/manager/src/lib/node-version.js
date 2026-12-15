/**
 * node-version: which Node a target's commands run under, from its own `.nvmrc`,
 * since one brand spans Node majors.
 *
 * The pinned major is matched against nvm's installed versions (the highest
 * wins) and its bin dir is prepended to PATH, so node, npm and npx all resolve
 * to it. No .nvmrc means the inherited PATH; a pinned major that is not
 * installed is a hard error naming the `nvm install` to run.
 */
const path = require('node:path');
const os = require('node:os');
const jetpack = require('fs-jetpack');

/** nvm's installed-versions dir, under the `NVM_DIR` of the env it is handed. */
function nvmVersionsDir(env) {
  return path.join(env.NVM_DIR || path.join(os.homedir(), '.nvm'), 'versions', 'node');
}

/**
 * Parse the Node major out of an .nvmrc spec ('v24/*', 'v24', '24', '24.1.0' → 24).
 *
 * @param {string} content - Raw .nvmrc content.
 * @returns {number|null} The major, or null when unparseable.
 */
function parseNvmrcMajor(content) {
  const match = String(content || '').trim().match(/^v?(\d+)/);
  return match ? Number(match[1]) : null;
}

/**
 * Find the target's .nvmrc — the target root is the ONE authored home (the
 * backend's stage step copies it into dist/ for the Firebase runtime).
 *
 * @param {string} targetDir - The target directory commands run in.
 * @returns {{ spec: string, file: string }|null} The trimmed spec + its file.
 */
function findNvmrc(targetDir) {
  const file = path.join(targetDir, '.nvmrc');
  const content = jetpack.read(file);
  if (content && content.trim()) {
    return { spec: content.trim(), file };
  }
  return null;
}

/**
 * Find the highest nvm-installed Node for a major (24 → { version, binDir }).
 *
 * @param {number} major - Required Node major.
 * @param {object} [options]
 * @param {object} [options.env] - The environment naming nvm's folder (default: process.env).
 * @returns {{ version: string, binDir: string }|null} Best install, or null.
 */
function findInstalledNode(major, { env = process.env } = {}) {
  const versions = (jetpack.list(nvmVersionsDir(env)) || [])
    .map((name) => {
      const match = name.match(/^v(\d+)\.(\d+)\.(\d+)$/);
      return match ? { name, parts: [Number(match[1]), Number(match[2]), Number(match[3])] } : null;
    })
    .filter(Boolean)
    .filter((v) => v.parts[0] === major)
    .sort((a, b) => b.parts[1] - a.parts[1] || b.parts[2] - a.parts[2]);

  if (!versions.length) {
    return null;
  }
  return {
    version: versions[0].name,
    binDir: path.join(nvmVersionsDir(env), versions[0].name, 'bin'),
  };
}

/**
 * Resolve which Node a target's commands should run under.
 *
 * @param {string} targetDir - The directory the command will run in.
 * @param {object} [options] - `env`, as findInstalledNode takes it.
 * @returns {null|object} null (no/unparseable .nvmrc: inherited PATH),
 *   { major, spec, file, version, binDir } (binDir null when the current
 *   Node already matches), or { major, spec, file, error } (major not
 *   installed in nvm).
 */
function resolveTargetNode(targetDir, { env = process.env } = {}) {
  const found = findNvmrc(targetDir);
  if (!found) {
    return null;
  }

  const major = parseNvmrcMajor(found.spec);
  if (!major) {
    return null;
  }

  const currentMajor = Number(process.versions.node.split('.')[0]);
  if (major === currentMajor) {
    return { major, spec: found.spec, file: found.file, version: `v${process.versions.node}`, binDir: null };
  }

  const installed = findInstalledNode(major, { env });
  if (!installed) {
    return {
      major,
      spec: found.spec,
      file: found.file,
      error: `Node v${major} required by .nvmrc (${found.spec}) is not installed — run: nvm install ${major}`,
    };
  }

  return { major, spec: found.spec, file: found.file, version: installed.version, binDir: installed.binDir };
}

/**
 * Env overrides for a spawned command so node/npm/npx resolve to the target's
 * Node ({} when the inherited PATH is already right).
 *
 * @param {object|null} resolved - A resolveTargetNode() result.
 * @param {object} [options]
 * @param {object} [options.env] - The environment whose `PATH` it goes ahead of (default: process.env).
 * @returns {object} Env override ({ PATH } or {}).
 */
function nodeEnvFor(resolved, { env = process.env } = {}) {
  if (!resolved?.binDir) {
    return {};
  }
  return { PATH: `${resolved.binDir}${path.delimiter}${env.PATH}` };
}

module.exports = { parseNvmrcMajor, findInstalledNode, resolveTargetNode, nodeEnvFor };
