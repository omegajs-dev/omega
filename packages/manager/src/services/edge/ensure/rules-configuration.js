/**
 * Ensure configuration rules match `edge.providers.cloudflare.rules.configuration`, through
 * the one logic of the rule steps (lib/ruleset-helper.js).
 */
const { isDeepStrictEqual } = require('node:util');
const { ensureRules, baseRule, baseDiffers } = require('../lib/ruleset-helper.js');

module.exports = async function ensureRulesConfiguration(context) {
  return ensureRules(context, {
    key: 'rules-configuration',
    phase: 'http_config_settings',
    label: 'configuration rules',
    name: 'Configuration Rules',
    description: 'Configuration rules managed by Omega Manager',
    rules: context.brandConfig?.edge?.providers?.cloudflare?.rules?.configuration ?? [],
    expected: (configRule, currentRule) => ({
      ...baseRule(configRule, currentRule),
      action: 'set_config',
      action_parameters: configRule.settings || {},
    }),
    differs: (current, expected) => baseDiffers(current, expected)
      || !isDeepStrictEqual(current.action_parameters || {}, expected.action_parameters),
  });
};
