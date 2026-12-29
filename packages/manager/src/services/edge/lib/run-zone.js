/**
 * The brand's Cloudflare zone as this run knows it, the one place each step that depends on
 * the domain reads its state from. The steps that add the zone and that wait for it keep what
 * Cloudflare told them, and in a run with neither, as one of `--service=cloud`, the first
 * reader looks it up.
 */

/**
 * Keep the zone for the rest of the run.
 *
 * @param {object} context - Service or handler context: every service of a run has the same `brand`
 * @param {object} zone - The zone as Cloudflare answers it
 * @returns {object} That zone
 */
function keepZone({ brand }, zone) {
  brand.zone = zone;
  return zone;
}

/**
 * The zone of the brand's domain.
 *
 * @param {object} context - Service or handler context: `brand`, and `cloudflareApi`, asked when the run has none yet
 * @param {string} name - The registrable domain
 * @returns {Promise<object|null>} Null when Cloudflare has none
 */
async function runZone(context, name) {
  const { brand, cloudflareApi } = context;
  if (brand.zone) return brand.zone;

  const zone = await cloudflareApi.getZoneByName(name);
  return zone && keepZone(context, zone);
}

/** Whether Cloudflare serves the domain. With any other zone a step that needs it steps aside, since `domain` has done the waiting. */
const isActive = (zone) => zone.status === 'active';

module.exports = { runZone, keepZone, isActive };
