/**
 * Ensure redirect rules match `edge.providers.cloudflare.rules.redirect`.
 *
 * 1. Reads the http_request_dynamic_redirect entrypoint ruleset (or notes it needs creating).
 * 2. Diffs each configured rule by description: creates missing, updates stale, removes
 *    every rule config does not name (an empty list removes them all).
 * 3. POSTs a new ruleset if missing; PUTs the merged ruleset if updating.
 */
const { isDeepStrictEqual } = require('node:util');
const chalk = require('chalk').default;
const { cacheRead } = require('../lib/read-cache.js');
const { fetchRuleset, applyRuleset, getZoneId, zoneGate, pruneRules } = require('../lib/ruleset-helper.js');

module.exports = async function ensureRulesRedirect(context) {
  const { cloudflareApi: api, brandRoot, brandConfig, options = {} } = context;
  const zoneId = getZoneId(context);
  const gated = zoneGate(context, 'rulesRedirect');
  if (gated) return gated;

  // === READ ===
  const { ruleset, needsCreate } = await fetchRuleset(api, zoneId, 'http_request_dynamic_redirect');
  const readCount = ruleset?.rules?.length || 0;
  console.log(`      ${chalk.green('✓')} Read ${chalk.dim(`(${readCount} items)`)}`);
  cacheRead(brandRoot, 'rules-redirect', { count: readCount, ruleset, needsCreate });

  // === DIFF ===
  const redirectRulesConfig = brandConfig?.edge?.providers?.cloudflare?.rules?.redirect ?? [];
  const modifiedRules = ruleset?.rules ? [...ruleset.rules] : [];
  let hasChanges = false;

  for (const configRule of redirectRulesConfig) {
    const ruleName = configRule.name;
    const ruleIndex = modifiedRules.findIndex((rule) => rule.description === ruleName);
    const currentRule = ruleIndex >= 0 ? modifiedRules[ruleIndex] : null;

    const expectedRule = {
      ...currentRule,
      action: 'redirect',
      action_parameters: {
        from_value: {
          status_code: configRule.statusCode || 301,
          preserve_query_string: configRule.preserveQueryString !== undefined ? configRule.preserveQueryString : true,
          target_url: configRule.targetUrl || currentRule?.action_parameters?.from_value?.target_url,
        },
      },
      expression: configRule.expression || currentRule?.expression,
      description: ruleName,
      enabled: configRule.enabled !== undefined ? configRule.enabled : (currentRule?.enabled ?? true),
    };

    if (!currentRule) {
      console.log(`      ${chalk.dim('·')} create ${chalk.cyan(`"${ruleName}"`)}`);
      modifiedRules.push(expectedRule);
      hasChanges = true;
      continue;
    }

    const currentParams = currentRule.action_parameters?.from_value || {};
    const expectedParams = expectedRule.action_parameters.from_value;
    const needsUpdate =
      currentParams.status_code !== expectedParams.status_code
      || currentParams.preserve_query_string !== expectedParams.preserve_query_string
      || !isDeepStrictEqual(currentParams.target_url, expectedParams.target_url)
      || currentRule.expression !== expectedRule.expression
      || currentRule.enabled !== expectedRule.enabled;

    if (needsUpdate) {
      console.log(`      ${chalk.dim('·')} update ${chalk.cyan(`"${ruleName}"`)}`);
      modifiedRules[ruleIndex] = expectedRule;
      hasChanges = true;
    }
  }

  const pruned = pruneRules(modifiedRules, redirectRulesConfig.map((r) => r.name));
  hasChanges = hasChanges || pruned.removedAny;

  if (!hasChanges) {
    console.log(`      ${chalk.dim('⊘ No changes needed')}`);
    return;
  }

  // === WRITE ===
  const output = await applyRuleset(api, zoneId, {
    ruleset,
    needsCreate,
    rules: pruned.rules,
    phase: 'http_request_dynamic_redirect',
    name: 'Redirect Rules',
    description: 'Redirect rules managed by Omega Manager',
    label: 'Redirect rules',
    dryRun: options.dryRun,
  });

  return { output: { redirect: output } };
};
