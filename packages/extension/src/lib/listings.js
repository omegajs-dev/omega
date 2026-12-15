// The Firefox listing id: the add-on id addons.mozilla.org knows this extension
// by, at `targets.<name>.listings.firefox.id` in config. Its readers take the
// RESOLVED config, where `listings` sits at the top level: the package task, the
// publish task and the local scaffold. What Chrome and Edge need before an
// upload is devkit's ship-plan (listingPaths).

/**
 * A browser's store listing id from the resolved config.
 *
 * @param {object} config - The resolved config (build.getConfig()).
 * @param {string} browser - `firefox`, the one store read through here.
 * @returns {string} The id, or '' when the brand has not declared one.
 */
function listingId(config, browser) {
  const listing = config && config.listings && config.listings[browser];

  return (listing && listing.id) || '';
}

/**
 * The Firefox add-on id a brand's own facts name, when it has declared none. AMO
 * adopts the packaged manifest's gecko id as the add-on guid, so the package
 * task and the local scaffold, which pins it into config/omega.json5, must both
 * derive it here.
 *
 * @param {object} config - The resolved config (build.getConfig()).
 * @returns {string} e.g. `extension@example.com`, or '' with no brand facts at all.
 */
function deriveFirefoxId(config) {
  let host = null;
  try { host = new URL(config?.brand?.url).hostname; } catch (e) { /* no brand url: fall through to brand.id */ }
  host = host || (config?.brand?.id ? `${config.brand.id}.extension` : null);

  return host ? `extension@${host}` : '';
}

/**
 * The config path a listing id is declared at, for a fix line a human can act on.
 *
 * @param {string} target - This extension target's NAME (its folder under targets/).
 * @param {string} browser - `firefox`, the one store read through here.
 * @returns {string} e.g. `targets.extension.listings.firefox.id`.
 */
function listingConfigPath(target, browser) {
  return `targets.${target}.listings.${browser}.id`;
}

module.exports = { listingId, deriveFirefoxId, listingConfigPath };
