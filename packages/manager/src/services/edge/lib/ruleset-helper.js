/**
 * Shared helpers for Cloudflare ruleset operations (cache, redirect,
 * configuration, response-headers, security). Each phase is reachable via:
 *   GET    /zones/{id}/rulesets/phases/{phase}/entrypoint   (fetch)
 *   POST   /zones/{id}/rulesets                              (create when missing)
 *   PUT    /zones/{id}/rulesets/{rulesetId}                  (update existing)
 * A never-used phase answers "could not find entrypoint ruleset", detected
 * here so the first write POSTs a new ruleset.
 *
 * Config is the phase's whole list: a rule is matched by its name (Cloudflare's
 * `description`), and one config does not name is dropped, hand-made or nameless.
 */
const chalk = require('chalk').default;
const { dryRunPlan } = require('../../../lib/run-gates.js');
const { printRemoved } = require('../../../lib/removed.js');

/**
 * Refuse a config list that gives one value twice: the zone keeps one item per
 * value, so a list naming it twice could never settle and is a config error.
 *
 * @param {string[]} values - The values config gives, e.g. the rule names
 * @param {string} kind - What the list holds, e.g. 'rule'
 * @param {string} key - What an item is matched by, e.g. 'name'
 * @throws {Error} Naming the first value given twice
 */
function refuseTwice(values, kind, key) {
  const seen = new Set();
  for (const value of values) {
    if (seen.has(value)) {
      throw new Error(`config names the ${kind} "${value}" twice: a ${kind} is matched by its ${key}, so each ${key} appears once in the list`);
    }
    seen.add(value);
  }
}

/**
 * Keep, per name config gives, the first rule the zone lists under it; drop
 * every other rule and print the one line naming them. A later rule under a
 * configured name (a twin) is named with its id, apart from the one that stays.
 *
 * @param {object[]} rules - The phase's rules, config's already merged in
 * @param {string[]} configNames - The rule names config gives
 * @returns {{ rules: object[], removedAny: boolean }} The rules to write back, and whether any went
 * @throws {Error} When config names one rule twice, before anything is written
 */
function pruneRules(rules, configNames) {
  refuseTwice(configNames, 'rule', 'name');
  const names = new Set(configNames);

  const kept = [];
  const removed = [];
  const keptNames = new Set();
  for (const rule of rules) {
    if (names.has(rule.description) && !keptNames.has(rule.description)) {
      keptNames.add(rule.description);
      kept.push(rule);
    } else {
      removed.push(rule);
    }
  }

  printRemoved(removed.map((rule) => {
    if (names.has(rule.description)) return `"${rule.description}" (${rule.id})`;
    return rule.description ? `"${rule.description}"` : rule.id;
  }));
  return { rules: kept, removedAny: removed.length > 0 };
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
  fetchRuleset, applyRuleset, getZoneId, zoneGate, pruneRules, refuseTwice,
};
