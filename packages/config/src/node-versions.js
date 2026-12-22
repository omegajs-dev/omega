/**
 * node-versions: the resolved `node` section, the one reader for everything that
 * writes a Node version into a file (each scaffold, the backend stage, the root
 * pins). The versions themselves are schema-node.js's defaults.
 */

const { schemaDefaults } = require('./defaults.js');
const { loadConfig, hasOmegaConfig } = require('./load.js');
const { resolveSeedMode } = require('./seed.js');

/**
 * The Node majors a project resolves to. Loads the production view, so the same
 * config writes the same committed files on every machine, and leaves no line in
 * the machine registry.
 * @param {string} projectDir - A brand root, a target root, or a standalone project's root.
 * @param {string} [type] - The framework type that runs there; omitted = the root's own view.
 * @param {object} [options]
 * @param {object} [options.env] - The env object the config loads with (default: process.env).
 * @returns {{ toolchain: number, runtime?: number }} `runtime` on a backend alone.
 *   The schema defaults where the project has no config yet.
 */
function nodeVersions(projectDir, type, { env = process.env } = {}) {
  const defaults = schemaDefaults(type).node;
  if (!hasOmegaConfig(projectDir)) return defaults;

  const resolve = (dir, view) => loadConfig(dir, view, { environment: 'production', record: false, env }).config.node;
  const node = resolve(projectDir, type);

  // The load only reports a wrong type, and this answer is written into files
  // npm and Google act on.
  for (const key of Object.keys(defaults)) {
    if (!Number.isInteger(node?.[key])) {
      throw new Error(`config.node.${key} must be a whole number, the Node major, as in \`node: { ${key}: ${defaults[key]} }\`: got \`node: ${JSON.stringify(node)}\` in the config of ${projectDir}`);
    }
  }

  // One `npm install` at the brand root serves every target, and npm holds it to the root's version
  const { brandRoot } = resolveSeedMode(projectDir);
  const brand = brandRoot ? resolve(brandRoot) : node;
  if (node.toolchain !== brand.toolchain) {
    throw new Error(`config.node.toolchain is one version for the whole brand (${brand.toolchain}), and ${projectDir} sets its own (${node.toolchain}): set it once, at the top of the brand's config`);
  }

  return node;
}

module.exports = { nodeVersions };
