/**
 * ensureTarget, loaded FRESH under a recording peer installer so it holds the
 * recorder however it requires it: a scaffold case never reaches npm. npm is
 * offline in its env, so a missed stub fails instead of downloading.
 */
const path = require('path');
const { ownEnv } = require('@omega.js/backend/test');

const TARGET_DEPENDENCIES = path.join(__dirname, '..', '..', 'dist', 'vendor', 'devkit', 'target-dependencies.js');
const ENSURE_TARGET = path.join(__dirname, '..', '..', 'dist', 'cli', 'utils', 'ensure-target.js');

/**
 * Run ensureTarget with the peer install recorded, never performed.
 *
 * @param {object} options - What ensureTarget takes (`projectDir`, `log`), its `env` aside.
 * @returns {Promise<{ result: object, peers: object[] }>} Its result, and every peer-install call it made.
 */
async function ensureTargetOffline(options) {
  const module = require(TARGET_DEPENDENCIES);
  const real = module.ensurePeerDependencies;
  const peers = [];

  module.ensurePeerDependencies = async (input) => { peers.push(input); };
  delete require.cache[ENSURE_TARGET];

  try {
    const result = await require(ENSURE_TARGET).ensureTarget({ ...options, env: ownEnv({ npm_config_offline: 'true' }) });
    return { result, peers };
  } finally {
    module.ensurePeerDependencies = real;
    delete require.cache[ENSURE_TARGET];
  }
}

module.exports = { ensureTargetOffline };
