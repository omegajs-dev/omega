/**
 * The one on/off rule of a config switch. It loads no other module, so a web
 * page can bundle it alone: env-when.js pulls in the whole schema.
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
 * A feature is on unless the config turns it off: absent means on, and a
 * `false` at the path or at any section above it means off (the tri-state
 * opt-out "Disable permanently" writes).
 * @param {string} path - Dotted path of the switch.
 * @returns {function} The rule.
 */
function onUnlessOff(path) {
  const parts = path.split('.');
  const test = (config) => {
    let node = config;
    for (const part of parts) {
      if (node === false) return false;
      if (node == null || typeof node !== 'object') return true;
      node = Object.hasOwn(node, part) ? node[part] : undefined;
    }
    return node !== false;
  };

  return rule(test, { text: `${path} is not false`, path, switches: [path] });
}

module.exports = { rule, onUnlessOff };
