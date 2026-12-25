/**
 * Ensure cache rules match `edge.providers.cloudflare.cacheRules`, through the one logic of
 * the rule steps (lib/ruleset-helper.js).
 */
const { ensureRules, baseRule, baseDiffers } = require('../lib/ruleset-helper.js');

module.exports = async function ensureCacheRules(context) {
  return ensureRules(context, {
    key: 'cache-rules',
    phase: 'http_request_cache_settings',
    label: 'cache rules',
    name: 'Cache Rules',
    description: 'Cache rules managed by Omega Manager',
    rules: context.brandConfig?.edge?.providers?.cloudflare?.cacheRules ?? [],
    expected: (configRule, currentRule) => ({
      ...baseRule(configRule, currentRule),
      action: 'set_cache_settings',
      action_parameters: {
        cache: true,
        // Nullish, never falsy: 0 is a legal TTL a brand can mean
        edge_ttl: { mode: 'override_origin', default: configRule.edgeTtl ?? 31536000 },
        browser_ttl: { mode: 'override_origin', default: configRule.browserTtl ?? 14400 },
      },
    }),
    differs: (current, expected) => baseDiffers(current, expected)
      || current.action_parameters?.edge_ttl?.default !== expected.action_parameters.edge_ttl.default
      || current.action_parameters?.browser_ttl?.default !== expected.action_parameters.browser_ttl.default,
  });
};
