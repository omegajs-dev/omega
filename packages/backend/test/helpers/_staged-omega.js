/**
 * A REAL Omega of a case's own, for an emulator suite whose case needs the
 * run's brand with one config value changed. It boots as a runner host on a
 * copy of the run's staged project, on the run's firebase-admin, and on a
 * scratch home for the case, so its config load records no brand.
 * `_`-prefixed: the runner skips it in discovery.
 */
const fs = require('node:fs');
const path = require('node:path');
const JSON5 = require('json5');
const { mkTmp } = require('@omega.js/backend/test');
const { Omega } = require('../../dist/omega/index.js');
const { takeScratchHome } = require('../../dist/vendor/devkit/test/scratch-home.js');

/**
 * Boot an instance on a copy of the run's staged project whose
 * `config/omega.json5` is changed by `edit` alone.
 * @param {object} t - The case (its scratch home ends with it)
 * @param {object} config - The run's config (`projectDir` read)
 * @param {Function} edit - Called with the parsed staged config, changes it in place
 * @returns {Omega} The instance
 */
function stagedOmegaWith(t, config, edit) {
  t.after(takeScratchHome());
  const dir = mkTmp('omega-staged-');
  fs.cpSync(path.join(config.projectDir, 'dist'), dir, { recursive: true });

  const file = path.join(dir, 'config', 'omega.json5');
  const staged = JSON5.parse(fs.readFileSync(file, 'utf8'));
  edit(staged);
  fs.writeFileSync(file, JSON.stringify(staged, null, 2));

  return new Omega().initialize({ cwd: dir, runnerHost: true });
}

module.exports = { stagedOmegaWith };
