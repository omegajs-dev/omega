/**
 * Ensure response header transform rules match `edge.providers.cloudflare.rules.responseHeaders`.
 *
 * Different from other ruleset operations: always uses PUT, but targets either
 * the existing ruleset's ID or the phase's entrypoint URL when it doesn't yet
 * exist. The list written keeps every rule without omega's ref, then config's.
 */
const chalk = require('chalk').default;
const { cacheRead } = require('../lib/read-cache.js');
const { fetchRuleset, getZoneId, zoneGate, ruleRef, withoutStaleRules, printPruned } = require('../lib/ruleset-helper.js');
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
  const responseHeadersConfig = brandConfig?.edge?.providers?.cloudflare?.rules?.responseHeaders;
  if (!responseHeadersConfig || responseHeadersConfig.length === 0) {
    console.log(`      ${chalk.dim('⊘ No changes needed')}`);
    return;
  }

  const existingRules = ruleset?.rules || [];
  const configuredRules = responseHeadersConfig.map((rule) => ({
    ref: ruleRef(rule.name),
    description: rule.name,
    expression: rule.expression,
    action: 'rewrite',
    action_parameters: {
      headers: Object.fromEntries(
        Object.entries(rule.headers).map(([name, value]) => [name, { operation: 'set', value }]),
      ),
    },
    enabled: rule.enabled,
  }));

  // Foreign rules stay first in their order, then config's; only omega's own
  // rules are compared, ignoring Cloudflare metadata (id, version, last_updated)
  const split = withoutStaleRules(existingRules, responseHeadersConfig.map((rule) => rule.name));
  const { foreign } = split;
  const ownRules = existingRules.filter((rule) => !foreign.includes(rule));
  printPruned(split);
  const rules = [...foreign, ...configuredRules];
  const normalize = (rule) => ({
    ref: rule.ref,
    description: rule.description,
    expression: rule.expression,
    action: rule.action,
    action_parameters: rule.action_parameters,
    enabled: rule.enabled,
  });
  const rulesChanged = JSON.stringify(ownRules.map(normalize)) !== JSON.stringify(configuredRules.map(normalize));

  if (!rulesChanged) {
    console.log(`      ${chalk.dim('⊘ No changes needed')}`);
    return;
  }

  console.log(`      ${chalk.dim('·')} ${chalk.bold(configuredRules.length)} rules`);

  if (options.dryRun) {
    return dryRunPlan('update response header rules', { status: 'success', output: { responseHeaders: { planned: configuredRules.length } } });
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
