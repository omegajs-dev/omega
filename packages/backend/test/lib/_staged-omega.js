/**
 * A REAL Omega of a case's own, for an emulator suite: `omegaOn` is the run's
 * brand on an env of the case's own, `stagedOmegaWith` that brand with one
 * config value changed. Each boots as a runner host, on the run's
 * firebase-admin. `_`-prefixed: the runner skips it in discovery.
 */
const fs = require('node:fs');
const path = require('node:path');
const JSON5 = require('json5');
const { mkTmp, ownEnv } = require('@omega.js/backend/test');
const { Omega } = require('../../dist/omega/index.js');

/**
 * Boot an instance on the project `omega` runs, on `env`. It reads that object
 * live, so a case may change its own copy afterwards.
 * @param {Omega} omega - The run's instance (`cwd` read)
 * @param {Object<string, string>} env - The case's own env
 * @returns {Omega} The instance
 */
function omegaOn(omega, env) {
  return new Omega().initialize({ cwd: omega.cwd, runnerHost: true, env });
}

/**
 * Boot an instance on a copy of the run's staged project whose
 * `config/omega.json5` is changed by `edit` alone. Its env names a scratch
 * home, so the copy's config load records no brand.
 * @param {object} config - The run's config (`projectDir` read)
 * @param {Function} edit - Called with the parsed staged config, changes it in place
 * @param {Object<string, string|undefined>} [env] - Vars set on its own env; `undefined` removes one
 * @returns {Omega} The instance
 */
function stagedOmegaWith(config, edit, env) {
  const dir = mkTmp('omega-staged-');
  fs.cpSync(path.join(config.projectDir, 'dist'), dir, { recursive: true });

  const file = path.join(dir, 'config', 'omega.json5');
  const staged = JSON5.parse(fs.readFileSync(file, 'utf8'));
  edit(staged);
  fs.writeFileSync(file, JSON.stringify(staged, null, 2));

  return new Omega().initialize({ cwd: dir, runnerHost: true, env: ownEnv({ ...env, OMEGA_HOME: mkTmp('omega-staged-home-') }) });
}

module.exports = { omegaOn, stagedOmegaWith };
