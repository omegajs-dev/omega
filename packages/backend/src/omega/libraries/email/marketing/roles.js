/**
 * The email roles (campaigns, newsletter): whether each is on, why it is off, and the
 * provider module that serves it. Callers read these as statics of Marketing (index.js).
 * The gate: docs/backend/email-system.md § Email providers and roles.
 */
const { EMAIL_PROVIDERS, emailProviderForRole } = require('@omega.js/config/email-providers');
const { emailRoleOn } = require('@omega.js/config/env-when');
const { providerModule } = require('../providers/index.js');
const { envReader } = require('../../env.js');

// The role words (campaigns, newsletter), one per provider row
const ROLES = Object.values(EMAIL_PROVIDERS).map((row) => row.role);

// Where a campaign that names no role goes: one list alone, or a person on both gets it twice
const DEFAULT_ROLES = ['campaigns'];

/**
 * Why a role is off, in the words of a log: the config line that turned it off
 * (config's emailRoleOn), else the missing env key on its provider's row.
 *
 * @param {object} config - omega.config
 * @param {string} role - The role word (`campaigns`, `newsletter`)
 * @param {object} [options]
 * @param {object} [options.env] - The env object the key is read from (default `process.env`)
 * @param {boolean} [options.keys] - `false` asks the config alone, whatever key is missing
 * @returns {string|null} Null while the role is on
 */
function roleOff(config, role, { env, keys = true } = {}) {
  const configOn = emailRoleOn(role);

  if (!configOn(config)) {
    return configOn.offLine(config);
  }

  const { envKey } = emailProviderForRole(role);

  return !keys || envReader({ env }).has(envKey) ? null : `no ${envKey}`;
}

/**
 * Whether a role is on: nothing in roleOff() turns it off.
 *
 * @param {object} config - omega.config
 * @param {string} role - The role word (`campaigns`, `newsletter`)
 * @param {object} [options] - roleOff()'s
 * @returns {boolean}
 */
function roleOn(config, role, options) {
  return roleOff(config, role, options) === null;
}

/**
 * Why nothing can go out through any of these roles, in the one wording a campaign, the
 * newsletter and the monthly prune print: `the campaigns role is off (<why>)` for each.
 *
 * @param {object} config - omega.config
 * @param {string[]} [roles] - The role words a send names; none means DEFAULT_ROLES
 * @param {object} [options] - roleOff()'s
 * @returns {string|null} Null while one of them is on, for an empty list, and for a word that
 *   is no role: sendCampaign() answers those two
 */
function rolesOff(config, roles, options) {
  const asked = roles || DEFAULT_ROLES;

  if (!asked.length || asked.some((word) => !ROLES.includes(word) || roleOn(config, word, options))) {
    return null;
  }

  return asked.map((role) => `the ${role} role is off (${roleOff(config, role, options)})`).join(' and ');
}

/**
 * The provider module serving a role, from the registry (providers/index.js)
 * by its row id. Callers read its functions at call time, so the module stays
 * one object.
 *
 * @param {string} role - The role word (`campaigns`, `newsletter`)
 * @returns {object} The provider module
 */
function roleProvider(role) {
  return providerModule(emailProviderForRole(role).id);
}

module.exports = { ROLES, DEFAULT_ROLES, roleOff, roleOn, rolesOff, roleProvider };
