/**
 * machineEnv(home, extra, drop) and seededMachine(prefix): a developer's machine a
 * case makes for itself. A child that must never reach the real omega home or
 * Claude config runs on a HOME the case owns, so "the real list" is the case's file.
 */
const fs = require('node:fs');
const path = require('node:path');
const { mkTmp } = require('workkit-core/test');
const { ownEnv } = require('./with-env.js');
const { verbEnv } = require('./verb-child.js');

// The one brand a seeded machine's list holds, as another run on it left it.
const KEPT_BRAND = { id: 'kept-brand', name: 'Kept', url: 'https://kept.example' };

/**
 * A process's env on the machine whose HOME is `home`: verbEnv's, with no omega
 * home and no Claude config folder named, so each falls to its place under HOME.
 * @param {string} home - The machine's HOME (and USERPROFILE)
 * @param {object} [extra] - Vars set over the rest
 * @param {(key: string) => boolean} [drop] - A caller's own keys to drop besides
 * @returns {object}
 */
function machineEnv(home, extra = {}, drop = undefined) {
  return verbEnv({ HOME: home, USERPROFILE: home, OMEGA_HOME: undefined, CLAUDE_CONFIG_DIR: undefined, ...extra }, drop);
}

/**
 * A fresh machine whose `~/.omega/brands.json` holds one brand, `kept-brand`.
 * @param {string} prefix - The temp folder's name prefix
 * @returns {{ root: string, home: string, list: string, bytes: Buffer }} The folder, its HOME, the list file and its bytes
 */
function seededMachine(prefix) {
  // Loaded here, not with the door, so a suite that never seeds a machine never loads the config package.
  const { recordBrand } = require('@omega.js/config');
  const root = mkTmp(prefix);
  const home = path.join(root, 'home');
  const kept = path.join(root, KEPT_BRAND.id);
  fs.mkdirSync(kept, { recursive: true });
  recordBrand({ ...KEPT_BRAND, root: kept }, { env: ownEnv({ OMEGA_HOME: path.join(home, '.omega') }) });
  const list = path.join(home, '.omega', 'brands.json');
  return { root, home, list, bytes: fs.readFileSync(list) };
}

module.exports = { machineEnv, seededMachine };
