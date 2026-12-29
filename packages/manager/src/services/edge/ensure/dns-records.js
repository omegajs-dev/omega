/**
 * Ensure DNS records match `edge.providers.cloudflare.dns` plus the platform
 * record set (lib/dns-records-helpers.js).
 *
 * A subdomain project touches only its own records: the apex ones are the parent
 * brand's. The SendGrid set is not config at all but read live from SendGrid
 * before the diff, as is whether `emailurl.<domain>` may be proxied yet
 * (docs/manager/edge.md).
 */
const chalk = require('chalk').default;
const { pollWithSpinner } = require('@omega.js/devkit/flows');
const { change, firstLine } = require('../../../lib/change.js');
const { listAll } = require('../lib/cloudflare-api.js');
const { cacheRead } = require('../lib/read-cache.js');
const { getZoneId, hasZone } = require('../lib/ruleset-helper.js');
const { runZone, isActive } = require('../lib/run-zone.js');
const { diffRecords, placeOf } = require('../lib/dns-records-helpers.js');
const { resolveEmailProvider } = require('../../domain/lib/providers.js');
const { SendGridAPI } = require('../../campaigns/lib/sendgrid-api.js');
const { canPrompt, canWait, finishWith } = require('../../../lib/run-gates.js');
const { DNS_LIMIT_MS } = require('../../../lib/write-when-ready.js');

const LINK_BRANDING_PENDING_REASON = `SendGrid has not validated the branded link, so the emailurl CNAME stays unproxied; ${finishWith('edge')}`;

// A record as a change names it: several MX share one name, so theirs gives the server too
const valued = ({ type, name, content }) => `${type} ${name} (${content})`;
const named = (record) => (record.type === 'MX' ? valued(record) : `${record.type} ${record.name}`);

// What Cloudflare is sent for a record it does not hold yet
const newRecord = (record) => ({
  type: record.type,
  name: record.name,
  content: record.content,
  ttl: record.ttl || 1,
  proxied: record.proxied ?? false,
  priority: record.priority,
  comment: record.comment,
});

module.exports = async function ensureDnsRecords(context) {
  if (!hasZone(context)) return;

  const { cloudflareApi: api, brandRoot, brandConfig, domain, isSubdomainProject, options = {} } = context;
  const zoneId = getZoneId(context);

  // === READ === the whole zone, in pages as large as they come
  const records = await listAll(api, `/zones/${zoneId}/dns_records?per_page=5000`);
  console.log(`      ${chalk.green('✓')} Read ${chalk.dim(`(${records.length} items)`)}`);
  cacheRead(brandRoot, 'dns-records', { count: records.length, records });

  // === COMPARE ===
  // Tests inject a fake client via context.sendgridApi
  const { env = process.env } = options;
  const sendgridApi = context.sendgridApi || (env.SENDGRID_API_KEY ? new SendGridAPI({ env }) : null);
  // What the step ends on as a warning: the run summary prints these as its reason
  const warnings = [];
  const sendgrid = await resolveDomainAuth(context, sendgridApi, warnings);
  const linkBrandingValid = await resolveLinkBranding(context, sendgridApi, { sendgrid, records, warnings });
  const diff = diffRecords({ records, brandConfig, domain, isSubdomainProject, sendgrid, linkBrandingValid });
  const { toCreate = [], toUpdate = [], toDelete = [], toSwap = [], foreign = [], heldBack = [] } = diff || {};
  if (toCreate.length + toUpdate.length + toDelete.length + toSwap.length === 0) {
    console.log(`      ${chalk.dim('⊘ No changes needed')}`);
  }

  if (foreign.length > 0) {
    const old = heldBack.length > 0 ? `, and so does the old ${heldBack.map(named).join(', ')}` : '';
    const keep = resolveEmailProvider(brandConfig)
      ? 'set domain.email.providers to false'
      : 'write it in edge.providers.cloudflare.dns.records';
    warnings.push(`${foreign.map(named).join(', ')} is not in config and not of the picked mail service: it stays${old}, and omega adds none of its own beside it. To keep it, ${keep}; else delete it`);
    console.log(`      ${chalk.yellow('⚠')} ${warnings.at(-1)}`);
  }

  // === CHANGE === the creates come before the deletes, so a name is never without its record
  const unmade = new Set();
  for (const record of toCreate) {
    const made = await change(context, {
      what: `create ${named(record)}`,
      write: () => api.makeRequest(`/zones/${zoneId}/dns_records`, {
        method: 'POST',
        body: JSON.stringify(newRecord(record)),
      }),
    });
    if (!made && !options.dryRun) unmade.add(placeOf(record));
  }

  // Cloudflare refuses an alias beside an address, so the old goes with the new in one call: it
  // deletes first, then adds, and applies nothing when one of them is refused
  for (const { deletes, posts } of toSwap) {
    await change(context, {
      what: `replace ${deletes.map(valued).join(', ')} with ${posts.map(valued).join(', ')}`,
      write: () => api.makeRequest(`/zones/${zoneId}/dns_records/batch`, {
        method: 'POST',
        body: JSON.stringify({ deletes: deletes.map(({ id }) => ({ id })), posts: posts.map(newRecord) }),
      }),
    });
  }

  for (const record of toUpdate) {
    await change(context, {
      what: `update ${named(record)}`,
      write: () => api.makeRequest(`/zones/${zoneId}/dns_records/${record.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          type: record.type,
          name: record.name,
          content: record.content,
          ttl: record.ttl,
          proxied: record.proxied,
          comment: record.comment,
          priority: record.priority,
        }),
      }),
    });
  }

  for (const record of toDelete) {
    if (unmade.has(placeOf(record))) {
      console.log(`      ${chalk.dim(`⊘ ${valued(record)} stays until its new record is made`)}`);
      continue;
    }
    await change(context, {
      what: `delete ${valued(record)}`,
      write: () => api.makeRequest(`/zones/${zoneId}/dns_records/${record.id}`, { method: 'DELETE' }),
    });
  }

  if (warnings.length > 0) return { status: 'warned', reason: warnings.join('; ') };
};

/**
 * The `u<id>.<whitelabel>` host every SendGrid domain-auth record is built from,
 * read LIVE: a copy in config drifts the moment the account re-authenticates the
 * domain. Every no-answer SKIPS the SendGrid records and says why, and a
 * subdomain project has none to build, so it never asks.
 *
 * @param {object} context - The service context
 * @param {object|null} api - The SendGrid client (null without an API key)
 * @param {string[]} warnings - The step's own: a read that failed joins them
 * @returns {Promise<{ id: string, whitelabel: string }|null>}
 */
async function resolveDomainAuth({ domain, isSubdomainProject }, api, warnings) {
  if (isSubdomainProject) return null;

  if (!api) {
    console.log(`      ${chalk.yellow('⚠')} SendGrid records skipped: no ${chalk.cyan('SENDGRID_API_KEY')} to read the domain authentication with`);
    return null;
  }

  let domains;
  try {
    domains = await api.getAuthenticatedDomains();
  } catch (error) {
    warnings.push(`SendGrid records skipped: could not read the domain authentication: ${firstLine(error)}`);
    console.log(`      ${chalk.yellow('⚠')} ${warnings.at(-1)}`);
    return null;
  }

  const auth = (domains || []).find((entry) => (entry.domain || '').toLowerCase() === domain.toLowerCase());
  if (!auth) {
    console.log(`      ${chalk.yellow('⚠')} SendGrid records skipped: no authenticated domain for ${chalk.cyan(domain)} in SendGrid (the campaigns service creates it)`);
    return null;
  }

  const host = auth.dns?.mail_cname?.data;
  const parsed = /^u([^.]+)\.([^.]+)\.sendgrid\.net$/i.exec(host || '');
  if (!parsed) {
    console.log(`      ${chalk.yellow('⚠')} SendGrid records skipped: domain-auth host ${chalk.cyan(host || '(none)')} is not ${chalk.dim('u<id>.<whitelabel>.sendgrid.net')}`);
    return null;
  }

  console.log(`      ${chalk.green('✓')} SendGrid domain auth read live: ${chalk.dim(host)}`);
  return { id: parsed[1], whitelabel: parsed[2] };
}

/**
 * Has SendGrid VALIDATED the branded link host for this brand's domain?
 *
 * An unreachable SendGrid keeps what stands: a proxied record was validated once, and
 * proxying BEFORE validation locks the branding out of ever validating. NO ENTRY is
 * never waited on: the campaigns service creates it later in this same walk.
 * @param {object} context - The service context
 * @param {object|null} api - The SendGrid client (null without an API key)
 * @param {{ sendgrid: object|null, records: object[], warnings: string[] }} step - The live domain-auth
 *   values (null with no records to gate), the zone as it stands, and what the step ends on as a warning
 * @returns {Promise<boolean>} Whether the record belongs on the proxy
 */
async function resolveLinkBranding(context, api, { sendgrid, records, warnings }) {
  const { domain, zoneDomain, options = {} } = context;

  // No SendGrid records to gate: the domain-auth read found none (and already
  // said why), or a subdomain project, whose record set stops at the GitHub
  // Pages pair (the apex belongs to the parent).
  if (!sendgrid) {
    return false;
  }

  const host = `emailurl.${domain}`;

  let read = await readBrandedLink(api, host);

  // Nothing to WAIT for HERE: the campaigns service creates the branding LATER
  // IN THIS SAME WALK, so a wait would never end. The record still lands grey,
  // the state SendGrid validates against.
  if (read.link === null) {
    console.log(`      ${chalk.yellow('⚠')} ${chalk.cyan(`CNAME ${host}`)} stays unproxied: SendGrid has no link branding for that host yet. The campaigns service creates and validates it later in this run, then flips ${chalk.cyan(`CNAME ${host}`)} to proxied.`);
    return false;
  }

  if (read.link?.valid === true) return true;

  if (read.failed) {
    console.log(`      ${chalk.yellow('⚠')} Could not read SendGrid link branding${chalk.dim(`: ${read.failed}`)}`);
  }

  // Wait it out: a record takes minutes to spread, and the proxy flip belongs to THIS walk.
  // Nobody sees a record of a zone that is not active, nor one the zone lacks, so then nobody
  // waits. An unreachable API is no DNS that spreads, so only a person waits for it.
  const inZone = Boolean(read.failed) || holdsLink(records, read.link);
  const mayWait = inZone && (read.failed ? canPrompt(options) : canWait(options));
  if (mayWait && isActive(await runZone(context, zoneDomain))) {
    await pollWithSpinner({
      // Ticks stay quiet: the first read already reported it
      check: async () => {
        read = read.link ? await checkBrandedLink(api, read.link) : await readBrandedLink(api, host);
        return { done: read.link?.valid === true || Boolean(read.refused) };
      },
      intervalMs: 10000,
      limitMs: DNS_LIMIT_MS,
      message: `Waiting for SendGrid to validate ${host}`,
      indent: '      ',
      env: options.env,
    });
  }

  if (read.link?.valid === true) return true;

  // The last read's own word: one that failed says nothing about the branding
  if (read.failed) {
    const proxied = records.some((record) => record.type === 'CNAME' && record.name === host && record.proxied);
    const state = proxied ? 'stays proxied' : 'is unproxied until it can be read';
    warnings.push(`could not read the link branding at SendGrid: ${read.failed}. The emailurl CNAME ${state}; ${finishWith('edge')}`);
    console.log(`      ${chalk.yellow('⚠')} ${chalk.cyan(`CNAME ${host}`)} ${state}. Once SendGrid answers, ${finishWith('edge')}`);
    return proxied;
  }

  warnings.push(LINK_BRANDING_PENDING_REASON);
  const why = inZone
    ? 'SendGrid has not validated the branded link. Once it has'
    : 'the zone does not hold the records SendGrid looks for yet, and this step writes them. Once they have spread';
  console.log(`      ${chalk.yellow('⚠')} ${chalk.cyan(`CNAME ${host}`)} stays unproxied: ${why}, ${finishWith('edge')}: the record flips to proxied, so emailed links land on HTTPS.`);
  return false;
}

/**
 * Whether the zone holds what SendGrid looks for behind a branded link. A proxied record is
 * none: it answers with Cloudflare's own addresses.
 *
 * @param {object[]} records - The zone as it stands
 * @param {object} link - The link's entry at SendGrid, whose `dns` names its records
 * @returns {boolean}
 */
function holdsLink(records, link) {
  return Object.values(link.dns).every(({ host, data }) => records.some((record) => (
    record.type === 'CNAME' && record.name === host && record.content === data && !record.proxied
  )));
}

/**
 * One read of SendGrid's branded-link list: this host's entry. The caller needs
 * the three answers apart, since only an entry that is not valid yet is worth
 * waiting on.
 *
 * @param {object} api - The SendGrid client
 * @param {string} host - The branded link host (`emailurl.<domain>`)
 * @returns {Promise<{ link?: object|null, failed?: string }>} `link`, null when the
 *   account has none for this host, or `failed`, SendGrid's own reason for a read that did
 */
async function readBrandedLink(api, host) {
  try {
    const links = await api.getBrandedLinks();
    return { link: (links || []).find((link) => `${link.subdomain}.${link.domain}`.toLowerCase() === host.toLowerCase()) || null };
  } catch (error) {
    return { failed: firstLine(error) };
  }
}

/**
 * Ask SendGrid to look at a branded link's records now: nothing else confirms a link, and the
 * list tells only what the last such look found.
 *
 * @param {object} api - The SendGrid client
 * @param {object} link - The link's entry
 * @returns {Promise<{ link?: object, failed?: string, refused?: boolean }>} As readBrandedLink
 *   answers; `refused` is true when the key may not ask, which no wait changes
 */
async function checkBrandedLink(api, link) {
  try {
    const { valid } = await api.validateBrandedLink(link.id);
    return { link: { ...link, valid } };
  } catch (error) {
    return { failed: firstLine(error), refused: Boolean(error.refused) };
  }
}
