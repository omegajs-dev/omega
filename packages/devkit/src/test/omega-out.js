/**
 * omegaOut(t, dir, framework, omega): a target that has one omega, and a registry whose
 * newest is another, or the same. The registry is loopback-registry.js's, up until the case ends.
 */

const path = require('node:path');
const jetpack = require('fs-jetpack');
const { startRegistry } = require('./loopback-registry.js');

/**
 * @param {object} t - The case
 * @param {string} dir - The target's folder; a manifest there keeps all else it holds, and a missing one is written
 * @param {string} framework - The target's framework package
 * @param {{installed: string, latest: string, spec?: string}} omega - The version the target has, the newest one out, and
 *   what its manifest asks for (default: the version it has)
 * @returns {Promise<{setting: {npm_config_registry: string}, asked: string[]}>} What sets an env's npm to that registry,
 *   and the paths it was asked for so far
 */
async function omegaOut(t, dir, framework, { installed, latest, spec = installed }) {
  const registry = await startRegistry({ [framework]: { latest, versions: [installed, latest] } });
  t.after(registry.close);

  const file = path.join(dir, 'package.json');
  const manifest = jetpack.read(file, 'json') ?? { private: true };
  const block = manifest.devDependencies?.[framework] ? 'devDependencies' : 'dependencies';
  jetpack.write(file, { ...manifest, [block]: { ...manifest[block], [framework]: spec } });
  jetpack.write(path.join(dir, 'node_modules', framework, 'package.json'), { name: framework, version: installed });

  return { setting: { npm_config_registry: registry.url }, asked: registry.requests };
}

module.exports = { omegaOut };
