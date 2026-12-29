/**
 * ensureRules(), the one logic of the six Cloudflare rule steps (cache, redirect,
 * configuration, request headers, response headers, security), and what every step of a
 * zone shares.
 *   GET    /zones/{id}/rulesets/phases/{phase}/entrypoint   (read)
 *   POST   /zones/{id}/rulesets                             (a phase never used)
 *   PUT    /zones/{id}/rulesets/{rulesetId}                 (one that holds rules)
 * Config is the phase's whole list: a rule is matched by its name (Cloudflare's
 * `description`), and one config does not name is dropped, hand-made or nameless. A step
 * that says which rules are its own (request headers) leaves every other one alone.
 */
const chalk = require('chalk').default;
const { change } = require('../../../lib/change.js');
const { printRemoved } = require('../../../lib/removed.js');
const { cacheRead } = require('./read-cache.js');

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
 * @param {object[]} rules - The phase's rules, as the zone lists them
 * @param {string[]} configNames - The rule names config gives
 * @returns {Map<string, object>} The rule that stays under each name
 * @throws {Error} When config names one rule twice, before anything is written
 */
function pruneRules(rules, configNames) {
  refuseTwice(configNames, 'rule', 'name');
  const names = new Set(configNames);

  const kept = new Map();
  const removed = [];
  for (const rule of rules) {
    if (names.has(rule.description) && !kept.has(rule.description)) {
      kept.set(rule.description, rule);
    } else {
      removed.push(rule);
    }
  }

  printRemoved(removed.map((rule) => {
    if (names.has(rule.description)) return `"${rule.description}" (${rule.id})`;
    return rule.description ? `"${rule.description}"` : rule.id;
  }));
  return kept;
}

/**
 * The entrypoint ruleset of a phase, or null for a phase the zone never used, which
 * Cloudflare answers with an error.
 */
async function fetchRuleset(api, zoneId, phase) {
  try {
    const data = await api.makeRequest(`/zones/${zoneId}/rulesets/phases/${phase}/entrypoint`);
    return data.result;
  } catch (error) {
    if (error.message.includes('10003') || error.message.includes('could not find entrypoint ruleset')) {
      return null;
    }
    throw error;
  }
}

/**
 * What every rule holds, whatever its phase: the zone's own fields (its id, a `ref`)
 * under config's name, expression and switch.
 *
 * @param {object} configRule - The rule as config writes it
 * @param {object} [currentRule] - The zone's rule of that name
 * @returns {object}
 */
function baseRule(configRule, currentRule) {
  return {
    ...currentRule,
    description: configRule.name,
    expression: configRule.expression || currentRule?.expression,
    enabled: configRule.enabled !== undefined ? configRule.enabled : (currentRule?.enabled ?? true),
  };
}

/** Whether two rules differ in what baseRule sets. */
function baseDiffers(current, expected) {
  return current.expression !== expected.expression || current.enabled !== expected.enabled;
}

/**
 * Make one phase of the zone hold config's rules, in config's order, with one write.
 * @param {object} context - Handler context
 * @param {string} spec.key - The step's name, for its cached read, `spec.phase` Cloudflare's phase, and `spec.label` what a line calls its rules
 * @param {string} spec.name - The ruleset's name, and `spec.description` its description, when it is made
 * @param {object[]} spec.rules - Config's rules
 * @param {Function} spec.expected - (configRule, currentRule) => the rule the zone should hold
 * @param {Function} spec.differs - (current, expected) => whether the zone's rule has to change
 * @param {Function} [spec.own] - (rule) => whether it is the step's own: every other one stays as it is, before those, and one `spec.sibling` says yes to may stand behind
 * @param {Function} [spec.hide] - (rule) => the rule as the read on disk holds it
 * @param {object|null} [spec.held] - What fetchRuleset answered a step that had to look first
 */
async function ensureRules(context, { key, phase, label, name, description, rules, expected, differs, own, sibling = () => false, hide = (rule) => rule, held }) {
  if (!hasZone(context)) return;

  const { cloudflareApi: api, brandRoot } = context;
  const zoneId = getZoneId(context);

  // === READ === null is an answer: a phase never used
  const ruleset = held === undefined ? await fetchRuleset(api, zoneId, phase) : held;
  const current = ruleset?.rules || [];
  console.log(`      ${chalk.green('✓')} Read ${chalk.dim(`(${current.length} items)`)}`);
  cacheRead(brandRoot, key, { count: current.length, ruleset: ruleset && { ...ruleset, rules: ruleset.rules?.map(hide) } });

  // === COMPARE === a rule that matches stays the zone's own object, so one look tells a
  // list that is new, shorter or in another order from the one the zone holds
  const others = own ? current.filter((rule) => !own(rule)) : [];
  const kept = pruneRules(current.filter((rule) => !others.includes(rule)), rules.map((rule) => rule.name));

  // Two brands of one zone each keep a rule for a host of their own, so the order of the two
  // means nothing, and neither brand's run moves its rule behind the other's
  const last = own ? current.findLastIndex(own) : -1;
  const behind = last >= 0 && current.slice(last + 1).every(sibling) ? current.slice(last + 1) : [];

  const list = [...others.filter((rule) => !behind.includes(rule)), ...rules.map((configRule) => {
    const currentRule = kept.get(configRule.name);
    const rule = expected(configRule, currentRule);
    if (currentRule && !differs(currentRule, rule)) return currentRule;

    console.log(`      ${chalk.dim('·')} ${currentRule ? 'update' : 'create'} ${chalk.cyan(`"${configRule.name}"`)}`);
    return rule;
  }), ...behind];

  if (list.length === current.length && list.every((rule, index) => rule === current[index])) {
    console.log(`      ${chalk.dim('⊘ No changes needed')}`);
    return;
  }
  if (list.length === current.length && list.every((rule) => current.includes(rule))) {
    console.log(`      ${chalk.dim('·')} ${own ? 'put it after the zone\'s other rules' : 'put the rules in config\'s order'}`);
  }

  // === CHANGE ===
  await change(context, {
    what: `${ruleset ? 'update' : 'create'} the ${label}${own ? '' : ` (${list.length} in config)`}`,
    write: () => (ruleset
      ? api.makeRequest(`/zones/${zoneId}/rulesets/${ruleset.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          rules: list,
          description: ruleset.description || description,
          kind: ruleset.kind,
          name: ruleset.name,
          phase: ruleset.phase,
        }),
      })
      : api.makeRequest(`/zones/${zoneId}/rulesets`, {
        method: 'POST',
        body: JSON.stringify({ name, description, kind: 'zone', phase, rules: list }),
      })),
  });
}

/**
 * Resolve the zone id for a handler: the zone operation's freshly-returned
 * state (serviceData) wins over the setup-time lookup, so a zone created
 * THIS run is visible to every later operation.
 */
function getZoneId(context) {
  return context.serviceData?.zoneId ?? context.zoneId ?? null;
}

/**
 * Whether there is a zone for a step to work on. With none the `zone` step planned it, or
 * could not make it, and said so itself, so a later step prints one dim line and is done.
 */
function hasZone(context) {
  if (getZoneId(context)) return true;

  console.log(`      ${chalk.dim(`⊘ No Cloudflare zone for ${context.zoneDomain} yet: nothing to do here before it exists`)}`);
  return false;
}

module.exports = {
  ensureRules, fetchRuleset, baseRule, baseDiffers, getZoneId, hasZone, refuseTwice,
};
