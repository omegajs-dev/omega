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
const { cacheRead } = require('../lib/read-cache.js');
const { getZoneId, zoneGate } = require('../lib/ruleset-helper.js');
const { diffRecords } = require('../lib/dns-records-helpers.js');
const { SendGridAPI } = require('../../campaigns/lib/sendgrid-api.js');
const { canPrompt, dryRunPlan } = require('../../../lib/run-gates.js');

const LINK_BRANDING_PENDING_REASON = 'SendGrid has not validated the branded link — the emailurl CNAME stays unproxied';

module.exports = async function ensureDnsRecords(context) {
  const { cloudflareApi: api, brandRoot, brandConfig, domain, isSubdomainProject, options = {} } = context;
  const zoneId = getZoneId(context);
  const gated = zoneGate(context, 'dnsRecords');
  if (gated) return gated;

  // === READ ===
  const data = await api.makeRequest(`/zones/${zoneId}/dns_records`);
  const records = data.result;
  console.log(`      ${chalk.green('✓')} Read ${chalk.dim(`(${records.length} items)`)}`);
  cacheRead(brandRoot, 'dns-records', { count: records.length, records });

  // === DIFF ===
  // Tests inject a fake client via context.sendgridApi
  const { env = process.env } = options;
  const sendgridApi = context.sendgridApi || (env.SENDGRID_API_KEY ? new SendGridAPI({ env }) : null);
  const sendgrid = await resolveDomainAuth(context, sendgridApi);
  const { valid: linkBrandingValid, pending: linkBrandingPending } = await resolveLinkBranding(context, sendgridApi, sendgrid);
  const diff = diffRecords({ records, brandConfig, domain, isSubdomainProject, sendgrid, linkBrandingValid });
  if (!diff) {
    console.log(`      ${chalk.dim('⊘ No changes needed')}`);
    if (linkBrandingPending) {
      return { status: 'warned', reason: LINK_BRANDING_PENDING_REASON };
    }
    return;
  }

  if (options.dryRun) {
    // The SendGrid host is READ, never written, so a dry run reads it too and
    // names what it found — the plan covers the same records a real run does
    // ([#692](https://github.com/Omega-JS-Stack/omega/issues/692)).
    const sendgridPlan = sendgrid ? ` (SendGrid domain auth read live: u${sendgrid.id}.${sendgrid.whitelabel}.sendgrid.net)` : '';
    dryRunPlan(`create ${diff.toCreate.length}, update ${diff.toUpdate.length}, delete ${diff.toDelete.length}${sendgridPlan}`);
    return {
      status: 'success',
      output: { dns: { planned: { create: diff.toCreate.length, update: diff.toUpdate.length, delete: diff.toDelete.length } } },
    };
  }

  // === WRITE ===
  const output = { created: [], updated: [], deleted: [], errors: [] };

  for (const record of diff.toCreate) {
    try {
      await api.makeRequest(`/zones/${zoneId}/dns_records`, {
        method: 'POST',
        body: JSON.stringify({
          type: record.type,
          name: record.name,
          content: record.content,
          ttl: record.ttl || 1,
          proxied: record.proxied ?? false,
          priority: record.priority,
          comment: record.comment,
        }),
      });
      output.created.push({ name: record.name, type: record.type });
      console.log(`      ${chalk.green('✓')} Created ${chalk.cyan(`${record.type} ${record.name}`)}`);
    } catch (error) {
      output.errors.push({ name: record.name, type: record.type, error: error.message });
      console.error(`      ${chalk.red('✗')} Failed to create ${chalk.cyan(`${record.type} ${record.name}`)}${chalk.dim(`: ${error.message}`)}`);
    }
  }

  for (const record of diff.toUpdate) {
    try {
      await api.makeRequest(`/zones/${zoneId}/dns_records/${record.id}`, {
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
      });
      output.updated.push({ name: record.name, type: record.type });
      console.log(`      ${chalk.green('✓')} Updated ${chalk.cyan(`${record.type} ${record.name}`)}`);
    } catch (error) {
      output.errors.push({ name: record.name, type: record.type, error: error.message });
      console.error(`      ${chalk.red('✗')} Failed to update ${chalk.cyan(`${record.type} ${record.name}`)}${chalk.dim(`: ${error.message}`)}`);
    }
  }

  for (const record of diff.toDelete) {
    try {
      await api.makeRequest(`/zones/${zoneId}/dns_records/${record.id}`, { method: 'DELETE' });
      output.deleted.push({ name: record.name, type: record.type, content: record.content });
      console.log(`      ${chalk.green('✓')} Deleted ${chalk.cyan(`${record.type} ${record.name}`)} (${chalk.dim(record.content)})`);
    } catch (error) {
      output.errors.push({ name: record.name, type: record.type, error: error.message });
      console.error(`      ${chalk.red('✗')} Failed to delete ${chalk.cyan(`${record.type} ${record.name}`)}${chalk.dim(`: ${error.message}`)}`);
    }
  }

  const parts = [];
  if (output.created.length > 0) parts.push(`${chalk.bold(output.created.length)} created`);
  if (output.updated.length > 0) parts.push(`${chalk.bold(output.updated.length)} updated`);
  if (output.deleted.length > 0) parts.push(`${chalk.bold(output.deleted.length)} deleted`);
  if (output.errors.length > 0) parts.push(`${chalk.bold(output.errors.length)} errors`);
  if (parts.length > 0) {
    console.log(`      Summary: ${parts.join(', ')}`);
  }

  const reasons = [];
  if (output.errors.length > 0) {
    reasons.push(`${output.errors.length} record(s) failed: ${output.errors.map((e) => e.name).join(', ')}`);
  }
  if (linkBrandingPending) {
    reasons.push(LINK_BRANDING_PENDING_REASON);
  }

  return {
    status: reasons.length > 0 ? 'warned' : 'success',
    ...(reasons.length > 0 ? { reason: reasons.join('; ') } : {}),
    output: { dns: output },
  };
};

/**
 * The `u<id>.<whitelabel>` host every SendGrid domain-auth record is built from,
 * read LIVE: a copy in config drifts the moment the account re-authenticates the
 * domain. Every no-answer SKIPS the SendGrid records and says why, and a
 * subdomain project has none to build, so it never asks.
 *
 * @param {object} context - The service context
 * @param {object|null} api - The SendGrid client (null without an API key)
 * @returns {Promise<{ id: string, whitelabel: string }|null>}
 */
async function resolveDomainAuth({ domain, isSubdomainProject }, api) {
  if (isSubdomainProject) return null;

  if (!api) {
    console.log(`      ${chalk.yellow('⚠')} SendGrid records skipped — no ${chalk.cyan('SENDGRID_API_KEY')} to read the domain authentication with`);
    return null;
  }

  let domains;
  try {
    domains = await api.getAuthenticatedDomains();
  } catch (error) {
    console.log(`      ${chalk.yellow('⚠')} SendGrid records skipped — could not read the domain authentication${chalk.dim(`: ${error.message}`)}`);
    return null;
  }

  const auth = (domains || []).find((entry) => (entry.domain || '').toLowerCase() === domain.toLowerCase());
  if (!auth) {
    console.log(`      ${chalk.yellow('⚠')} SendGrid records skipped — no authenticated domain for ${chalk.cyan(domain)} in SendGrid (the campaigns service creates it)`);
    return null;
  }

  const host = auth.dns?.mail_cname?.data;
  const parsed = /^u([^.]+)\.([^.]+)\.sendgrid\.net$/i.exec(host || '');
  if (!parsed) {
    console.log(`      ${chalk.yellow('⚠')} SendGrid records skipped — domain-auth host ${chalk.cyan(host || '(none)')} is not ${chalk.dim('u<id>.<whitelabel>.sendgrid.net')}`);
    return null;
  }

  return { id: parsed[1], whitelabel: parsed[2] };
}

/**
 * Has SendGrid VALIDATED the branded link host for this brand's domain?
 *
 * An unreachable SendGrid answers NO: an unproxied record is safe, while proxying
 * BEFORE validation locks the branding out of ever validating. NO ENTRY is never
 * waited on: the campaigns service creates it later in this same walk.
 *
 * @param {object} context - The service context
 * @param {object|null} api - The SendGrid client (null without an API key)
 * @param {object|null} sendgrid - The live domain-auth values, null with no records to gate
 * @returns {Promise<{ valid: boolean, pending: boolean }>} - `pending`: a live branding not valid yet
 */
async function resolveLinkBranding(context, api, sendgrid) {
  const { domain, options = {} } = context;

  // No SendGrid records to gate: the domain-auth read found none (and already
  // said why), or a subdomain project, whose record set stops at the GitHub
  // Pages pair (the apex belongs to the parent).
  if (!sendgrid) {
    return { valid: false, pending: false };
  }

  const host = `emailurl.${domain}`;

  const branding = await readBrandedLink(api, host, true);

  // Nothing to WAIT for HERE: the campaigns service creates the branding LATER
  // IN THIS SAME WALK, so a wait would never end. The record still lands grey,
  // the state SendGrid validates against.
  if (branding === null) {
    console.log(`      ${chalk.yellow('⚠')} ${chalk.cyan(`CNAME ${host}`)} stays unproxied — SendGrid has no link branding for that host yet. The campaigns service creates and validates it later in this run (when campaigns is enabled for this brand), then flips ${chalk.cyan(`CNAME ${host}`)} to proxied.`);
    return { valid: false, pending: false };
  }

  let valid = branding?.valid === true;

  // Wait it out: SendGrid validates minutes after the CNAME lands, and the
  // proxy flip belongs to THIS walk (#662). Ticks stay quiet — the first read
  // already reported an unreachable API.
  if (!valid && canPrompt(options)) {
    const result = await pollWithSpinner({
      check: async () => ((await readBrandedLink(api, host))?.valid === true ? { done: true } : { done: false }),
      intervalMs: 10000,
      message: `Waiting for SendGrid to validate ${host}`,
      indent: '      ',
      env: options.env,
    });
    valid = result.success;
  }

  if (!valid) {
    console.log(`      ${chalk.yellow('⚠')} ${chalk.cyan(`CNAME ${host}`)} stays unproxied — SendGrid has not validated the branded link. Rerun ${chalk.cyan('omega manage')} once it has, and the record flips to proxied so emailed links land on HTTPS.`);
  }

  return { valid, pending: !valid };
}

/**
 * One read of SendGrid's branded-link list: this host's entry. The caller needs
 * the three answers apart, since only an entry that is not valid yet is worth
 * waiting on.
 *
 * @param {object} api - The SendGrid client
 * @param {string} host - The branded link host (`emailurl.<domain>`)
 * @param {boolean} [logError] - Report an unreachable API (the first read only)
 * @returns {Promise<object|null|undefined>} The branding entry; `null` when the
 *   account has none for this host; `undefined` when the read itself failed.
 */
async function readBrandedLink(api, host, logError = false) {
  try {
    const links = await api.getBrandedLinks();
    return (links || []).find((link) => `${link.subdomain}.${link.domain}`.toLowerCase() === host.toLowerCase()) || null;
  } catch (error) {
    if (logError) {
      console.log(`      ${chalk.yellow('⚠')} Could not read SendGrid link branding${chalk.dim(`: ${error.message}`)}`);
    }
    return undefined;
  }
}
