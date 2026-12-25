/**
 * Ensure the domain property (`sc-domain:{domain}`) exists in Search Console.
 *
 * An existing property is converged proof: nothing else to check. A missing
 * one is made in one pass: fetch the DNS_TXT verification token (idempotent:
 * Google returns the same token until it's used), add the TXT record via
 * Cloudflare (other google-site-verification records at the same name stay,
 * since each proves the domain to some account), verify, then add the property,
 * each only when the one before was made. A terminal run waits until DNS
 * propagates; any other asks Google ONCE and warns, and the rerun converges.
 */
const chalk = require('chalk').default;
const { change } = require('../../../lib/change.js');
const { writeWhenReady } = require('../../../lib/write-when-ready.js');
const { alreadyThere } = require('../../cloud/lib/refusals.js');
const { listAll } = require('../../edge/lib/cloudflare-api.js');

// Google answers this when the domain was verified by an earlier attempt
const isAlreadyVerified = (error) => error.message.includes('already verified')
  || error.message.includes('already been verified');

// Google's bad request while it cannot find the token in the domain's DNS. It answers a
// domain verified before with a bad request too
const isSpreading = (error) => !isAlreadyVerified(error) && [400, 'INVALID_ARGUMENT'].includes(error.status);

module.exports = async function ensureProperty(context) {
  const { searchConsoleApi: api, domain, propertyUrl, options = {} } = context;

  // === READ: does the domain property already exist? ===
  const sites = await api.listSites();
  const existing = sites.find((site) => site.siteUrl === propertyUrl);

  if (existing) {
    console.log(`      ${chalk.green('✓')} Domain property exists (${chalk.cyan(existing.permissionLevel)})`);
    return { state: { propertyUrl } };
  }

  console.log(`      ${chalk.dim('→')} Domain property ${chalk.cyan(propertyUrl)} does not exist yet`);

  // === Verification token (same token returned until verification succeeds) ===
  const { token } = await api.getVerificationToken(domain, 'DNS_TXT', 'INET_DOMAIN');
  if (!token) {
    throw new Error('No verification token received from Google Site Verification');
  }

  const { warning, stands } = await ensureTokenRecord(context, token);
  if (warning) return warning;
  if (!stands && !options.dryRun) return;

  const verified = await change(context, {
    what: `verify ${domain} at Google`,
    write: () => writeWhenReady(() => api.verifySite(domain, 'DNS_TXT', 'INET_DOMAIN'), {
      options,
      waits: isSpreading,
      message: 'Waiting for DNS propagation',
    }),
    known: (error) => isAlreadyVerified(error)
      || (isSpreading(error) ? 'the verification record is likely still spreading: rerun in a few minutes' : undefined),
  });
  if (!verified && !options.dryRun) return;

  const added = await change(context, {
    what: `add the property ${propertyUrl} to Search Console`,
    write: () => api.addSite(propertyUrl),
    known: alreadyThere,
  });
  if (!added) return;

  console.log(`      ${chalk.dim('→')} Dashboard: https://search.google.com/search-console?resource_id=${encodeURIComponent(propertyUrl)}`);
  return { state: { propertyUrl } };
};

/**
 * Put Google's token in the domain's DNS. The record lives at the property's own name
 * (apex '@', or the subdomain label for subdomain brands) in the APEX zone.
 *
 * @param {object} context - Handler context
 * @param {string} token - Google's verification token
 * @returns {Promise<{ stands: boolean, warning?: object }>} Whether the record is there, or
 *   the step's warned return when there is no zone to write it in
 */
async function ensureTokenRecord(context, token) {
  const { cloudflareApi, domain, apexDomain } = context;

  if (!cloudflareApi) {
    console.log(`      ${chalk.yellow('⚠')} No CLOUDFLARE_TOKEN: add this TXT record manually, then rerun:`);
    console.log(`        ${chalk.cyan(domain)}  TXT  ${chalk.cyan(`"${token}"`)}`);
    return { stands: false, warning: { status: 'warned', reason: 'no CLOUDFLARE_TOKEN: add the verification TXT record by hand', output: { property: { manualRecord: { name: domain, type: 'TXT', content: token } } } } };
  }

  const zone = await cloudflareApi.getZoneByName(apexDomain);
  if (!zone) {
    console.log(`      ${chalk.yellow('⚠')} No Cloudflare zone for ${chalk.cyan(apexDomain)}: rerun once the cloudflare service creates it`);
    return { stands: false, warning: { status: 'warned', reason: 'no Cloudflare zone yet', output: { property: { note: 'no Cloudflare zone yet' } } } };
  }

  const records = await listAll(cloudflareApi, `/zones/${zone.id}/dns_records?type=TXT&per_page=100`);
  const held = records.some((r) => r.type === 'TXT' && r.name === domain
    && (r.content === token || r.content === `"${token}"`));

  if (held) {
    console.log(`      ${chalk.dim('→')} Verification TXT record already in place`);
    return { stands: true };
  }

  const added = await change(context, {
    what: `add the verification TXT record of ${domain}`,
    write: () => cloudflareApi.makeRequest(`/zones/${zone.id}/dns_records`, {
      method: 'POST',
      body: JSON.stringify({
        type: 'TXT',
        name: domain === apexDomain ? '@' : domain.replace(`.${apexDomain}`, ''),
        content: `"${token}"`,
        ttl: 60,
        comment: 'Google domain verification',
      }),
    }),
  });
  return { stands: Boolean(added) };
}
