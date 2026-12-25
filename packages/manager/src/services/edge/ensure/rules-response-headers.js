/**
 * Ensure response header transform rules match `edge.providers.cloudflare.rules.responseHeaders`,
 * through the one logic of the rule steps (lib/ruleset-helper.js).
 */
const { isDeepStrictEqual } = require('node:util');
const { ensureRules, baseRule, baseDiffers } = require('../lib/ruleset-helper.js');

module.exports = async function ensureRulesResponseHeaders(context) {
  return ensureRules(context, {
    key: 'rules-response-headers',
    phase: 'http_response_headers_transform',
    label: 'response header rules',
    name: 'Response Header Rules',
    description: 'Response header rules managed by Omega Manager',
    rules: context.brandConfig?.edge?.providers?.cloudflare?.rules?.responseHeaders ?? [],
    expected: (configRule, currentRule) => ({
      ...baseRule(configRule, currentRule),
      action: 'rewrite',
      action_parameters: {
        headers: Object.fromEntries(
          Object.entries(configRule.headers).map(([header, value]) => [header, { operation: 'set', value }]),
        ),
      },
    }),
    differs: (current, expected) => baseDiffers(current, expected)
      || current.action !== expected.action
      || !isDeepStrictEqual(current.action_parameters, expected.action_parameters),
  });
};
