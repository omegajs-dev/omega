/**
 * Ensure SendGrid link branding for the brand's domain: the `emailurl.` host
 * every transactional link is rewritten through. A missing branding is created,
 * its CNAMEs written UNPROXIED, validated, then flipped to proxied.
 *
 * The records are written HERE, not left to the edge service: on a fresh brand's
 * FIRST walk edge finds no authenticated domain and writes none of the SendGrid
 * set, and a branding with no CNAME behind it can never validate.
 */
const chalk = require('chalk').default;
const { change } = require('../../../lib/change.js');
const { listAll } = require('../../edge/lib/cloudflare-api.js');
const { ensureSendGridEntry } = require('../lib/dns-sync.js');

// MUST match the name the edge record set builds (`emailurl.<domain>` in
// services/edge/lib/dns-records-helpers.js): the branding SendGrid validates
// and the CNAME Cloudflare serves are the same host or neither works.
const SUBDOMAIN = 'emailurl';

// The record set SendGrid returns for a branded link
const RECORD_KEYS = ['domain_cname', 'owner_cname'];

module.exports = async function ensureLinkBranding(context) {
  const { sendgridApi: api, cloudflareApi, domain, apexDomain, isSubdomainProject } = context;

  // A subdomain project owns no apex records: the parent brand's walk does,
  // which is why the edge service skips the whole SendGrid set for one. A
  // branding created here would wait forever on CNAMEs this brand never writes.
  if (isSubdomainProject) {
    console.log(`      ${chalk.dim(`⊘ Subdomain project: the parent brand owns the link branding for ${apexDomain}`)}`);
    return;
  }

  const host = `${SUBDOMAIN}.${domain}`;

  // === READ: is the host already branded and valid? ===
  const found = findBranding(await api.getBrandedLinks(), host);

  if (found?.valid) {
    console.log(`      ${chalk.green('✓')} Link branding ${chalk.cyan(host)} validated`);
    // A catch-up alone, which never warns: a branding THIS run did not validate is
    // the edge service's to reconcile, so a grey record here is a raced walk.
    if (cloudflareApi) {
      await proxyRecord(context, host);
    }
    return { output: { linkBranding: { id: found.id, valid: true } } };
  }

  const linkBranding = await ensureSendGridEntry(context, {
    found,
    make: () => change(context, {
      what: `brand the links of ${host} at SendGrid`,
      write: () => api.createBrandedLink(domain, SUBDOMAIN),
    }),
    recordKeys: RECORD_KEYS,
    validate: (id) => api.validateBrandedLink(id),
    isValid: (answer) => answer?.valid === true,
  });
  if (!linkBranding) return;

  if (!linkBranding.valid) {
    return { status: 'warned', reason: 'link branding validation pending: the emailurl CNAME stays unproxied', output: { linkBranding } };
  }

  console.log(`      ${chalk.green('✓')} Link branding ${chalk.cyan(host)} validated`);

  // === The flip: a validated branding may ride Cloudflare's proxy ===
  // Edge stays the reconciler: its next live read sees `valid: true` and
  // DESIRES the record proxied, so both services agree on the same state and
  // the rerun is a no-op either way.
  const proxied = await proxyRecord(context, host);

  return {
    ...(proxied ? {} : { status: 'warned', reason: 'link branding validated but the emailurl CNAME could not be proxied' }),
    output: { linkBranding: { ...linkBranding, proxied } },
  };
};

/** The account's branding entry for this host (ids are account-scoped). */
function findBranding(links, host) {
  return (links || []).find((link) => `${link.subdomain}.${link.domain}`.toLowerCase() === host.toLowerCase());
}

/**
 * Turn the proxy on for the branded-link CNAME.
 *
 * @param {object} context - Handler context
 * @param {string} host - The branded host
 * @returns {Promise<boolean>} Whether the record rides the proxy now
 */
async function proxyRecord(context, host) {
  const { cloudflareApi: api, apexDomain } = context;

  if (!api) {
    logManualFlip('No CLOUDFLARE_TOKEN', host);
    return false;
  }

  const zone = await api.getZoneByName(apexDomain);
  if (!zone) {
    logManualFlip(`No Cloudflare zone for ${apexDomain}`, host);
    return false;
  }

  const records = await listAll(api, `/zones/${zone.id}/dns_records?per_page=5000`);
  const match = records.find((r) => r.type === 'CNAME' && r.name === host);

  // The DNS sync above writes this record, so reaching here means the zone
  // answered without it (a hand-deleted record, or a read that raced a write).
  if (!match) {
    console.log(`      ${chalk.yellow('⚠')} No ${chalk.cyan(`CNAME ${host}`)} record in the zone: add ${chalk.cyan(`${host} → sendgrid.net`)} first, then rerun ${chalk.cyan('omega manage')} and it flips to proxied.`);
    return false;
  }

  if (match.proxied === true) {
    console.log(`      ${chalk.dim('→')} ${chalk.cyan(host)} already proxied`);
    return true;
  }

  const flipped = await change(context, {
    what: `turn the proxy on for CNAME ${host}, so emailed links land on HTTPS`,
    write: () => api.makeRequest(`/zones/${zone.id}/dns_records/${match.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ type: 'CNAME', name: host, content: match.content, ttl: 1, proxied: true, comment: match.comment }),
    }),
  });
  return Boolean(flipped);
}

function logManualFlip(why, host) {
  console.log(`      ${chalk.yellow('⚠')} ${why}: turn the proxy ON for ${chalk.cyan(`CNAME ${host}`)} manually (orange cloud), or rerun ${chalk.cyan('omega manage')} once Cloudflare is reachable.`);
}
