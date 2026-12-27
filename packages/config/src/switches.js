/**
 * The two on/off rules of a config switch, on by default and off by default, and which section
 * has one. They load no other module, so a web page can bundle them alone: env-when.js pulls in
 * the whole schema.
 */

/**
 * Give a test function its readable facts (env-when.js says what each one is).
 * @param {function(object): boolean} test - The check itself.
 * @param {object} facts - `{ text, note?, path?, switches? }`.
 * @returns {function(object): boolean} The rule.
 */
function rule(test, { text, note = null, path = null, switches = [] }) {
  const named = (config) => Boolean(test(config || {}));
  return Object.assign(named, { text, note, path, switches });
}

/**
 * What a config says at a switch: its own value there, or the `false` of a section above it.
 * @param {object} config - A config, or any part of one.
 * @param {string} path - Dotted path of the switch.
 * @returns {*} The value, undefined where the config says nothing.
 */
function switchAt(config, path) {
  let node = config;
  for (const part of path.split('.')) {
    if (node === false) return false;
    if (node == null || typeof node !== 'object') return undefined;
    node = Object.hasOwn(node, part) ? node[part] : undefined;
  }
  return node;
}

/**
 * A feature is on unless the config turns it off: absent means on, and a
 * `false` at the path or at any section above it means off (the tri-state
 * opt-out "Disable permanently" writes).
 * @param {string} path - Dotted path of the switch.
 * @returns {function} The rule.
 */
function onUnlessOff(path) {
  return rule((config) => switchAt(config, path) !== false, { text: `${path} is not false`, path, switches: [path] });
}

/**
 * A feature is off until the config turns it on: only a `true` at the path means on, so
 * absent, `null`, `false` and any other value are off, at the path or at a section above it.
 * @param {string} path - Dotted path of the switch.
 * @returns {function} The rule.
 */
function onlyWhenOn(path) {
  return rule((config) => switchAt(config, path) === true, { text: `${path} is true`, path, switches: [path] });
}

/**
 * Whether a section has an on/off switch of its own, so that a bare `false` in the section's
 * place is the short form of `enabled: false`.
 * @param {object[]} schema - Rule array in the schema.js entry format.
 * @param {string} path - Dotted path of the section.
 * @returns {boolean}
 */
function hasSwitch(schema, path) {
  return schema.some((entry) => entry.path === `${path}.enabled`);
}

module.exports = { rule, onUnlessOff, onlyWhenOn, hasSwitch };
