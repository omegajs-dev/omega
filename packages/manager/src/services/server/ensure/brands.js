/**
 * Sync the brand's registry entry to the company server's Firestore at
 * brands/{brand.id}. Only the whitelisted top-level config sections cross
 * (brand identity, repo owner info, sponsorship terms), and the document is
 * REPLACED whole, so a key removed from config leaves the registry too.
 */
const { ensureDoc } = require('../../../lib/ensure-doc.js');

// Only these top-level config sections are published to the registry
const SYNCED_KEYS = ['brand', 'repo', 'sponsorships'];

module.exports = async function ensureBrands(context) {
  const { brandConfig } = context;
  const path = `brands/${brandConfig.brand.id}`;

  return ensureDoc(context, {
    path,
    label: `the registry entry ${path}`,
    desired: Object.fromEntries(SYNCED_KEYS
      .filter((key) => brandConfig[key] !== undefined)
      .map((key) => [key, brandConfig[key]])),
  });
};
