/**
 * The `role.providers.<provider>` shape: "which provider did the brand pick?" is ONE
 * question, answered here for every role with one live provider (domain, translation,
 * devlog). A role that runs several at once (payment, analytics) iterates the block itself.
 *   - no `providers` block, or an empty one → the role's own default, else nothing chosen
 *   - `{ namecheap: {…} }`                  → chosen, with its settings
 *   - `{ namecheap: false }`                → turned off (`null` is no pick either)
 */

const { isPlainObject } = require('./merge.js');

/**
 * The chosen provider key in a `providers` block: the last one named that is not `false` or
 * `null`. The merge puts a more specific level's names last, so a brand's pick beats its
 * company's, and either beats the role's own default.
 *
 * @param {object} [providers] - A role's `providers` map
 * @param {string} [fallback] - The role's own default, the pick when no other name is live and
 *   the map does not turn it off
 * @returns {string|null} - The provider name, or null when none is chosen
 */
function chosenProvider(providers, fallback) {
  const named = isPlainObject(providers) ? providers : {};

  // The default stands first, so any other live name is found before it
  return [fallback, ...Object.keys(named)].findLast((name) => named[name] !== false && named[name] !== null) || null;
}

module.exports = { chosenProvider };
