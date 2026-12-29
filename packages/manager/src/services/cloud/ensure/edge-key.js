/**
 * End the walk with the brand's edge key and the rule that sends it. The edge service makes both,
 * but it runs long before `hosting`, the step right before this one, puts the API behind
 * Cloudflare. So its own step runs once more, on the same zone, unless it has ended well in this
 * walk: one walk is enough for a new brand, and for a key whose rule is missing.
 *
 * A brand that can have no key was told so by the edge service, and hears nothing here.
 */
const { canHaveEdgeKey } = require('@omega.js/config/edge-key');
const ensureRulesRequestHeaders = require('../../edge/ensure/rules-request-headers.js');
const { runZone } = require('../../edge/lib/run-zone.js');

module.exports = async function ensureEdgeKey(context) {
  const { brand, cloudflareApi, brandConfig, apexDomain } = context;
  // Left on the brand by the edge service's step, and by none when that service did not run
  const { endedWell, said } = brand.edgeStep || {};

  if (!cloudflareApi || endedWell || !canHaveEdgeKey(brandConfig)) return;

  const zone = await runZone(context, apexDomain);

  return ensureRulesRequestHeaders({ ...context, zoneDomain: apexDomain, zoneId: zone?.id, said });
};
