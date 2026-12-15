/**
 * Shared helpers for Cloudflare ruleset operations (cache, redirect,
 * configuration, response-headers, security). Each phase is reachable via:
 *   GET    /zones/{id}/rulesets/phases/{phase}/entrypoint   (fetch)
 *   POST   /zones/{id}/rulesets                              (create when missing)
 *   PUT    /zones/{id}/rulesets/{rulesetId}                  (update existing)
 * A never-used phase answers "could not find entrypoint ruleset", detected
 * here so the first write POSTs a new ruleset.
 *
 * Each rule omega writes carries `ref: 'omega: <name>'`; a rule without it is
 * never removed, so a hand-made rule beside omega's stays.
 */
const chalk = require('chalk').default;
const { dryRunPlan } = require('../../../lib/run-gates.js');
const { printLeftAlone } = require('../../../lib/left-alone.js');

const REF_PREFIX = 'omega: ';

/**
 * The `ref` omega writes on a rule it owns: Cloudflare's own field for an
 * outside identifier, so the mark lives on the rule itself.
 */
function ruleRef(name) {
  return `${REF_PREFIX}${name}`;
}

/**
 * Split a ruleset's rules against config's rule names. A rule config names is
 * kept; one config does not name is removed only when it carries omega's `ref`,
 * else it is foreign and kept too.
 *
 * @returns {{ kept: object[], removed: object[], foreign: object[] }}
 */
function withoutStaleRules(rules, configNames) {
  const names = new Set(configNames);
  const removed = rules.filter((rule) => !names.has(rule.description) && rule.ref?.startsWith(REF_PREFIX));
  const foreign = rules.filter((rule) => !names.has(rule.description) && !rule.ref?.startsWith(REF_PREFIX));
  return { kept: rules.filter((rule) => !removed.includes(rule)), removed, foreign };
}

/**
 * The rule a step builds on: the current one, or for a rule found by name
 * without omega's `ref`, the current one without its `id`, `version` and
 * `last_updated`, since Cloudflare treats a changed `ref` as a new rule.
 */
function ruleBase(currentRule, name) {
  if (!currentRule) return {};
  if (currentRule.ref === ruleRef(name)) return currentRule;
  const { id, version, last_updated, ...rest } = currentRule;
  return rest;
}

/**
 * Print what a ruleset step drops and what it leaves alone: the split
 * `withoutStaleRules` answers.
 */
function printPruned({ removed, foreign }) {
  for (const rule of removed) {
    console.log(`      ${chalk.dim('·')} remove ${chalk.cyan(`"${rule.description}"`)}`);
  }
  printLeftAlone(foreign.map((rule) => `"${rule.description || rule.id}"`));
}

/**
 * Drop the stale rules of a ruleset step and print what goes and what stays.
 * Answers the rules to write back and whether any went.
 */
function pruneRules(rules, configNames) {
  const split = withoutStaleRules(rules, configNames);
  printPruned(split);
  return { rules: split.kept, removedAny: split.removed.length > 0 };
}

/**
 * Fetch the entrypoint ruleset for a phase. Returns { ruleset, needsCreate }.
 */
async function fetchRuleset(api, zoneId, phase) {
  try {
    const data = await api.makeRequest(`/zones/${zoneId}/rulesets/phases/${phase}/entrypoint`);
    return { ruleset: data.result, needsCreate: false };
  } catch (error) {
    if (error.message.includes('10003') || error.message.includes('could not find entrypoint ruleset')) {
      return { ruleset: null, needsCreate: true };
    }
    throw error;
  }
}

/**
 * Apply rules to the zone — POST if the ruleset doesn't exist yet, PUT otherwise.
 * Logs success/failure with `label` (e.g. "Cache rules").
 *
 * Returns { updated, planned?, error? } suitable for the output field.
 */
async function applyRuleset(api, zoneId, { ruleset, needsCreate, rules, phase, name, description, label, dryRun = false }) {
  const output = { updated: false };

  if (dryRun) {
    dryRunPlan(`${needsCreate ? 'create' : 'update'} ${label} (${rules.length} rules)`);
    output.planned = needsCreate ? 'create' : 'update';
    return output;
  }

  try {
    if (needsCreate) {
      await api.makeRequest(`/zones/${zoneId}/rulesets`, {
        method: 'POST',
        body: JSON.stringify({ name, description, kind: 'zone', phase, rules }),
      });
      output.updated = true;
      console.log(`      ${chalk.green('✓')} ${label} created`);
    } else {
      await api.makeRequest(`/zones/${zoneId}/rulesets/${ruleset.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          rules,
          description: ruleset.description || description,
          kind: ruleset.kind,
          name: ruleset.name,
          phase: ruleset.phase,
        }),
      });
      output.updated = true;
      console.log(`      ${chalk.green('✓')} ${label} updated`);
    }
  } catch (error) {
    output.error = error.message;
    console.error(`      ${chalk.red('✗')} ${label} failed${chalk.dim(`: ${error.message}`)}`);
  }

  return output;
}

/**
 * Resolve the zone id for a handler: the zone operation's freshly-returned
 * state (serviceData) wins over the setup-time lookup — so a zone created
 * THIS run is visible to every later operation (omega-manager only saw it on
 * the next run).
 */
function getZoneId(context) {
  return context.serviceData?.zoneId ?? context.zoneId ?? null;
}

/**
 * Gate for zone-scoped operations: no zoneId means the zone doesn't exist
 * yet — reachable only in a dry-run (live runs create the zone first, its
 * id flowing through serviceData, subdomain parents included), where the
 * op plans instead of calling the API with
 * zones/null. Returns the handler's early return, or null to proceed.
 */
function zoneGate(context, key) {
  if (getZoneId(context)) {
    return null;
  }
  if (context.options?.dryRun) {
    return dryRunPlan(
      `reconcile ${key} once zone ${context.zoneDomain} exists`,
      { status: 'success', output: { [key]: { planned: 'after-zone' } } },
    );
  }
  return { status: 'warned', reason: 'no Cloudflare zone available', output: { [key]: { note: 'no zone available' } } };
}

module.exports = {
  fetchRuleset, applyRuleset, getZoneId, zoneGate,
  ruleRef, withoutStaleRules, ruleBase, printPruned, pruneRules,
};
