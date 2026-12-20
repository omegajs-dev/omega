/**
 * The `role.providers.<provider>` shape: "which provider did the brand pick?" is ONE
 * question, answered here for every role with one live provider (domain, translation,
 * devlog). A role that runs several at once (payment, analytics) iterates the block itself.
 *   - no `providers` block, or an empty one → nothing chosen, the role's service skips
 *   - `{ namecheap: {…} }`                  → chosen, with its settings
 *   - `{ namecheap: false }`                → deliberately disabled
 */

const { isPlainObject } = require('./merge.js');

/**
 * The chosen provider key in a `providers` block.
 *
 * @param {object} [providers] - A role's `providers` map
 * @returns {string|null} - The provider name, or null when none is chosen
 */
function chosenProvider(providers) {
  if (!isPlainObject(providers)) {
    return null;
  }

  return Object.keys(providers).find((name) => providers[name] !== false) || null;
}

module.exports = { chosenProvider };
