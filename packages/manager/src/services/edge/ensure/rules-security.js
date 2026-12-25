/**
 * Ensure custom firewall rules match `edge.providers.cloudflare.rules.security`, `skip` rules
 * mostly, through the one logic of the rule steps (lib/ruleset-helper.js).
 */
const { isDeepStrictEqual } = require('node:util');
const { ensureRules, baseRule, baseDiffers } = require('../lib/ruleset-helper.js');

module.exports = async function ensureRulesSecurity(context) {
  return ensureRules(context, {
    key: 'rules-security',
    phase: 'http_request_firewall_custom',
    label: 'security rules',
    name: 'Security Rules',
    description: 'Security rules managed by Omega Manager',
    rules: context.brandConfig?.edge?.providers?.cloudflare?.rules?.security ?? [],
    expected: (configRule, currentRule) => {
      const phases = configRule.skipPhases || currentRule?.action_parameters?.phases;
      const ruleset = configRule.skipRuleset || currentRule?.action_parameters?.ruleset;
      return {
        ...baseRule(configRule, currentRule),
        action: configRule.action || 'skip',
        action_parameters: {
          products: configRule.skipProducts || currentRule?.action_parameters?.products || [],
          ...(phases ? { phases } : {}),
          ...(ruleset ? { ruleset } : {}),
        },
        logging: {
          enabled: configRule.logging !== undefined ? configRule.logging : (currentRule?.logging?.enabled ?? false),
        },
      };
    },
    differs: (current, expected) => baseDiffers(current, expected)
      || current.action !== expected.action
      || !isDeepStrictEqual(current.action_parameters?.products || [], expected.action_parameters.products)
      || !isDeepStrictEqual(current.action_parameters?.phases || [], expected.action_parameters.phases || [])
      || current.action_parameters?.ruleset !== expected.action_parameters.ruleset
      || (current.logging?.enabled ?? false) !== expected.logging.enabled,
  });
};
