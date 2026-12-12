/**
 * The helpers one in-app call is handed, by the names in its spec's `helpers`:
 * the list devkit's createInApp chose from the layer's driver, `viewHelpers` for
 * a call with a view, else `helpers`. `handedValues` hands them in the process
 * the payload runs in, `handedText` in a page, as an expression of its realm.
 */

// Each helper a page can be handed, as an expression of the page's realm.
const PAGE_REALM = { page: 'window' };

// <names> picked from <available>: a name the harness cannot hand there is a driver list out of step with it.
function pick(available, names, where) {
  const missing = names.find((name) => !Object.hasOwn(available, name));
  if (missing) {
    throw new Error(`the harness hands no "${missing}" ${where}: it hands ${Object.keys(available).join(', ')} there`);
  }
  return Object.fromEntries(names.map((name) => [name, available[name]]));
}

/**
 * The helpers' object a payload is called with in this process.
 * @param {object} values - Every helper the harness can hand here, by name.
 * @param {Array<string>} names - The spec's `helpers`.
 * @returns {object} The named helpers.
 */
function handedValues(values, names) {
  return pick(values, names, 'in the main process');
}

/**
 * The helpers' object a payload is called with in a page or a worker, as text.
 * @param {Array<string>} names - The spec's `helpers`.
 * @returns {string} An object expression of the page's realm.
 */
function handedText(names) {
  const realm = pick(PAGE_REALM, names, 'in a page');
  return `{ ${Object.entries(realm).map(([name, expression]) => `${name}: ${expression}`).join(', ')} }`;
}

module.exports = { handedValues, handedText };
