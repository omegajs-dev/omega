/**
 * Ensure Cloudflare Web Analytics (the beacon injected at the edge) matches
 * `edge.providers.cloudflare.webAnalytics.enabled`.
 *
 * Web Analytics is ACCOUNT-level: one RUM site record per zone, whose
 * automatic install injects the beacon into every page the zone serves.
 *
 * Its site is the one of the account's whose ruleset is this zone, and a missing one is
 * created only when config wants it on. A 403 on the list (no "Account Settings Write" on
 * the token) returns warned; the walk continues.
 */
const chalk = require('chalk').default;
const { onUnlessOff } = require('@omega.js/config/env-when');
const { change } = require('../../../lib/change.js');
const { cacheRead } = require('../lib/read-cache.js');
const { accountId: resolveAccountId } = require('../lib/account-id.js');
const { getZoneId, hasZone } = require('../lib/ruleset-helper.js');
const { isForbidden, listAll } = require('../lib/cloudflare-api.js');

const counterOn = onUnlessOff('edge.providers.cloudflare.webAnalytics.enabled');

const PERMISSION_REASON = 'CLOUDFLARE_TOKEN lacks the "Account Settings Write" permission, so Web Analytics was not reconciled: add it to the token';

module.exports = async function ensureWebAnalytics(context) {
  if (!hasZone(context)) return;

  const { cloudflareApi: api, brandRoot, brandConfig, zoneDomain } = context;
  const zoneId = getZoneId(context);
  const account = await resolveAccountId(context);

  // === READ ===
  let sites;
  try {
    sites = await listAll(api, `/accounts/${account}/rum/site_info/list`);
  } catch (error) {
    if (!isForbidden(error)) throw error;
    console.log(`      ${chalk.yellow('⚠')} ${PERMISSION_REASON}`);
    return { status: 'warned', reason: PERMISSION_REASON, output: { webAnalytics: { error: error.message } } };
  }
  const site = sites.find((s) => s.ruleset?.zone_tag === zoneId) || null;
  console.log(`      ${chalk.green('✓')} Read ${chalk.dim(`(${sites.length} items)`)}`);
  cacheRead(brandRoot, 'web-analytics', { count: sites.length, site });

  // === COMPARE ===
  const desired = counterOn(brandConfig);
  const current = site ? site.ruleset.enabled === true : false;
  if (desired === current) {
    console.log(`      ${chalk.dim('⊘ No changes needed')}`);
    return;
  }

  // === CHANGE ===
  await change(context, {
    what: `turn Web Analytics ${desired ? 'on' : 'off'} for ${zoneDomain}`,
    write: () => (site
      ? api.makeRequest(`/accounts/${account}/rum/site_info/${site.site_tag}`, {
        method: 'PUT',
        body: JSON.stringify({ auto_install: true, enabled: desired }),
      })
      : api.makeRequest(`/accounts/${account}/rum/site_info`, {
        method: 'POST',
        body: JSON.stringify({ zone_tag: zoneId, host: zoneDomain, auto_install: true }),
      })),
  });
};
