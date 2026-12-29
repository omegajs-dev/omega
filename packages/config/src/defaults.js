/**
 * Schema-derived defaults: a schema entry declares its own `default:`, and everything
 * derives from that. `schemaDefaults(target)` builds the merge chain's LOWEST layer, and
 * `defaultsOver(brand, company)` names the lines of a brand's file that hold one over its
 * company's answer. No default is ever written into a brand's or a company's file.
 *
 * A key with no sane framework answer (an owner decision, a tri-state that means "ask",
 * a provisioned id, anything secret-shaped) carries no `default:`.
 * The rules: docs/shared/config.md § Defaults.
 */

const { isDeepStrictEqual } = require('node:util');

const { SHARED_SCHEMA, TARGET_SCHEMAS } = require('./schema.js');
const { isPlainObject } = require('./merge.js');
const { withOneShape } = require('./offer-shape.js');
const { getAtPath } = require('./paths.js');

function hasDefault(rule) {
  return Object.prototype.hasOwnProperty.call(rule, 'default');
}

/**
 * The rules that carry a default: SHARED_SCHEMA always, plus that target's
 * refinements (they overlay the same top-level namespace loadConfig resolves).
 * @param {string} [target] - Canonical target name ('web', 'backend', ...).
 * @returns {object[]}
 */
function defaultRules(target) {
  const rules = target && TARGET_SCHEMAS[target]
    ? [...SHARED_SCHEMA, ...TARGET_SCHEMAS[target]]
    : SHARED_SCHEMA;

  return rules.filter(hasDefault);
}

/**
 * Set a value at a dot-path, creating the objects on the way.
 * @param {object} target
 * @param {string} dotted
 * @param {*} value
 */
function setAtPath(target, dotted, value) {
  const names = dotted.split('.');
  const leaf = names.pop();
  let node = target;

  for (const name of names) {
    if (!isPlainObject(node[name])) node[name] = {};
    node = node[name];
  }

  node[leaf] = value;
}

/**
 * The default config a brand that authors nothing gets: every schema
 * `default:` at its own dot-path. A fresh deep copy per call: a caller that
 * mutates the result can never reach back into the schema.
 * @param {string} [target] - Canonical target name; adds that target's refinements.
 * @returns {object}
 */
function schemaDefaults(target) {
  const defaults = {};

  for (const rule of defaultRules(target)) {
    setAtPath(defaults, rule.path, structuredClone(rule.default));
  }

  return defaults;
}

/**
 * What filling `present` from `incoming` does, key by key, never overwriting:
 * a path `present` lacks is ADDED at its highest missing point (one block,
 * not one edit per key inside it), and a path `present` already answers
 * differently is KEPT. An equal value is neither.
 * @param {object} incoming - The values on offer.
 * @param {object} present - The authored config they would fill.
 * @returns {{ added: Array<{ path: string, value: * }>, kept: Array<{ path: string, value: *, incoming: * }> }}
 */
function planMerge(incoming, present) {
  return collectPlan(incoming, present, '', { added: [], kept: [] });
}

function collectPlan(incoming, present, prefix, plan) {
  for (const [key, value] of Object.entries(incoming)) {
    const dotted = prefix ? `${prefix}.${key}` : key;
    const authored = isPlainObject(present) && Object.prototype.hasOwnProperty.call(present, key);

    if (!authored) {
      plan.added.push({ path: dotted, value });
      continue;
    }

    // Present and still a container on both sides → look for holes inside it.
    // A brand that authored anything else at this path (a scalar, false, null)
    // made a decision: never dive in, never overwrite.
    if (isPlainObject(value) && isPlainObject(present[key])) {
      collectPlan(value, present[key], dotted, plan);
    } else if (!isDeepStrictEqual(value, present[key])) {
      plan.kept.push({ path: dotted, value: present[key], incoming: value });
    }
  }

  return plan;
}

/**
 * Whether a value is a default, or a section holding nothing but parts of one. An
 * empty section is no default: its presence can be a pick somebody made.
 * @param {*} value - What a file holds.
 * @param {*} fallback - The schema's default at the same path.
 * @returns {boolean}
 */
function holdsOnlyDefaults(value, fallback) {
  if (isDeepStrictEqual(value, fallback)) return true;
  if (!isPlainObject(value) || !isPlainObject(fallback)) return false;

  const entries = Object.entries(value);
  return entries.length > 0
    && entries.every(([key, item]) => Object.hasOwn(fallback, key) && holdsOnlyDefaults(item, fallback[key]));
}

/**
 * The lines of a brand's file that hold omega's own default over another answer of its
 * company. A company's `targets.<name>` entry loses to the brand's shared keys and to its
 * own `targets.<name>` alike, so it is read against both, and only for a declared target.
 * @param {object} brand - The brand's omega.json5 as written.
 * @param {object|null} company - The company's, null for a brand with none.
 * @returns {Array<{ path: string, value: *, company: * }>} One entry per path, spelled as the brand's file does.
 */
function defaultsOver(brand, company) {
  const { targets: brandTargets = {}, ...brandShared } = brand;
  const { targets: companyTargets = {}, ...companyShared } = company || {};

  // One shape of a save offer hides the other, which the company wrote under another key: its section says which
  const answerAt = (answers, path) => {
    const said = getAtPath(answers, path);
    return said === undefined ? getAtPath(answers, path.slice(0, path.lastIndexOf('.'))) : said;
  };

  const hidden = (answers, present, defaults, prefix = '') => planMerge(withOneShape(answers), present).kept
    .filter(({ path, value }) => holdsOnlyDefaults(value, getAtPath(defaults, path)))
    .map(({ path, value }) => ({ path: `${prefix}${path}`, value, company: answerAt(answers, path) }));

  const found = hidden(companyShared, brandShared, schemaDefaults());

  for (const [name, answers] of Object.entries(companyTargets)) {
    const target = brandTargets[name];
    if (!isPlainObject(target) || !isPlainObject(answers)) continue;

    const prefix = `targets.${name}.`;
    const defaults = schemaDefaults(target.type);
    const own = hidden(answers, target, defaults, prefix);
    // A value the target's own entry chose beats the shared line, which then hides nothing
    const shared = hidden(answers, brandShared, defaults)
      .filter(({ path }) => getAtPath(withOneShape(target), path) === undefined || own.some((line) => line.path === `${prefix}${path}`));

    found.push(...own, ...shared);
  }

  // One shared line can hide the answers of several targets
  return found.filter(({ path }, index) => found.findIndex((line) => line.path === path) === index);
}

module.exports = { schemaDefaults, defaultRules, planMerge, defaultsOver, setAtPath };
