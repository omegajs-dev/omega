/**
 * Ensure redirect rules match `edge.providers.cloudflare.rules.redirect`, through the one
 * logic of the rule steps (lib/ruleset-helper.js).
 */
const { isDeepStrictEqual } = require('node:util');
const { ensureRules, baseRule, baseDiffers } = require('../lib/ruleset-helper.js');

module.exports = async function ensureRulesRedirect(context) {
  return ensureRules(context, {
    key: 'rules-redirect',
    phase: 'http_request_dynamic_redirect',
    label: 'redirect rules',
    name: 'Redirect Rules',
    description: 'Redirect rules managed by Omega Manager',
    rules: context.brandConfig?.edge?.providers?.cloudflare?.rules?.redirect ?? [],
    expected: (configRule, currentRule) => ({
      ...baseRule(configRule, currentRule),
      action: 'redirect',
      action_parameters: {
        from_value: {
          status_code: configRule.statusCode || 301,
          preserve_query_string: configRule.preserveQueryString !== undefined ? configRule.preserveQueryString : true,
          target_url: configRule.targetUrl || currentRule?.action_parameters?.from_value?.target_url,
        },
      },
    }),
    differs: (current, expected) => {
      const currentTarget = current.action_parameters?.from_value || {};
      const target = expected.action_parameters.from_value;
      return baseDiffers(current, expected)
        || currentTarget.status_code !== target.status_code
        || currentTarget.preserve_query_string !== target.preserve_query_string
        || !isDeepStrictEqual(currentTarget.target_url, target.target_url);
    },
  });
};
