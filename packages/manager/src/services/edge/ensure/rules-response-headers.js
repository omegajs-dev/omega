/**
 * Ensure response header transform rules match `edge.providers.cloudflare.rules.responseHeaders`.
 *
 * Different from other ruleset operations: always uses PUT, but targets either
 * the existing ruleset's ID or the phase's entrypoint URL when it doesn't yet
 * exist. The list written is config's, in config's order, compared whole.
 */
const { isDeepStrictEqual } = require('node:util');
const chalk = require('chalk').default;
const { cacheRead } = require('../lib/read-cache.js');
const { fetchRuleset, getZoneId, zoneGate, pruneRules } = require('../lib/ruleset-helper.js');
const { dryRunPlan } = require('../../../lib/run-gates.js');

const PHASE = 'http_response_headers_transform';

module.exports = async function ensureRulesResponseHeaders(context) {
  const { cloudflareApi: api, brandRoot, brandConfig, options = {} } = context;
  const zoneId = getZoneId(context);
  const gated = zoneGate(context, 'rulesResponseHeaders');
  if (gated) return gated;

  // === READ ===
  const { ruleset } = await fetchRuleset(api, zoneId, PHASE);
  const readCount = ruleset?.rules?.length || 0;
  console.log(`      ${chalk.green('✓')} Read`);
  cacheRead(brandRoot, 'rules-response-headers', {
    responseTransform: { count: readCount, ruleset },
  });

  // === DIFF ===
  const responseHeadersConfig = brandConfig?.edge?.providers?.cloudflare?.rules?.responseHeaders ?? [];
  const existingRules = ruleset?.rules || [];
  const { rules: kept } = pruneRules(existingRules, responseHeadersConfig.map((rule) => rule.name));
  const rules = responseHeadersConfig.map((configRule) => {
    const currentRule = kept.find((rule) => rule.description === configRule.name);
    return {
      ...currentRule,
      description: configRule.name,
      expression: configRule.expression,
      action: 'rewrite',
      action_parameters: {
        headers: Object.fromEntries(
          Object.entries(configRule.headers).map(([name, value]) => [name, { operation: 'set', value }]),
        ),
      },
      enabled: configRule.enabled !== undefined ? configRule.enabled : (currentRule?.enabled ?? true),
    };
  });

  // The whole list is compared, ignoring Cloudflare metadata (id, version, last_updated)
  const normalize = (rule) => ({
    description: rule.description,
    expression: rule.expression,
    action: rule.action,
    action_parameters: rule.action_parameters,
    enabled: rule.enabled,
  });
  const rulesChanged = !isDeepStrictEqual(existingRules.map(normalize), rules.map(normalize));

  if (!rulesChanged) {
    console.log(`      ${chalk.dim('⊘ No changes needed')}`);
    return;
  }

  console.log(`      ${chalk.dim('·')} ${chalk.bold(rules.length)} rules`);

  if (options.dryRun) {
    return dryRunPlan('update response header rules', { status: 'success', output: { responseHeaders: { planned: rules.length } } });
  }

  // === WRITE ===
  const output = { updated: false };
  try {
    const endpoint = ruleset?.id
      ? `/zones/${zoneId}/rulesets/${ruleset.id}`
      : `/zones/${zoneId}/rulesets/phases/${PHASE}/entrypoint`;

    const body = ruleset?.id
      ? { rules, phase: PHASE }
      : { rules };

    await api.makeRequest(endpoint, { method: 'PUT', body: JSON.stringify(body) });
    output.updated = true;
    console.log(`      ${chalk.green('✓')} Response header transform rules updated`);
  } catch (error) {
    output.error = error.message;
    console.error(`      ${chalk.red('✗')} Response header transform rules failed${chalk.dim(`: ${error.message}`)}`);
  }

  return { output: { responseHeaders: output } };
};
