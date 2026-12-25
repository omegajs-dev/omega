/**
 * A SendGrid entry that stands on DNS records, the one road of both whitelabel steps
 * (domain authentication, link branding): make it, write its records into the brand's
 * Cloudflare apex zone, and wait until SendGrid confirms it.
 *
 * Every record lands UNPROXIED: SendGrid resolves the host as a plain CNAME, and a
 * proxied record answers with Cloudflare's own addresses instead. With no Cloudflare
 * token, or no zone yet, the records are printed to add by hand, and the rerun converges.
 */
const chalk = require('chalk').default;
const { pollWithSpinner } = require('@omega.js/devkit/flows');

const { change } = require('../../../lib/change.js');
const { canPrompt } = require('../../../lib/run-gates.js');
const { listAll } = require('../../edge/lib/cloudflare-api.js');

/**
 * One of SendGrid's records in Cloudflare's own words.
 *
 * @param {{ type: string, host: string, data: string }} record
 * @returns {{ type: string, name: string, content: string }}
 */
const asCloudflare = (record) => ({ type: record.type.toUpperCase(), name: record.host, content: record.data });

/**
 * Write the records the zone lacks or holds with another content, or print them all when
 * there is no zone to write them in.
 *
 * @param {object} context - Handler context
 * @param {Array<{ key: string, record: object }>} records - SendGrid's own record set, each
 *   entry keyed by the name SendGrid gives it
 * @returns {Promise<{ byHand: boolean, unwritten: boolean }>} `byHand`: they were printed alone.
 *   `unwritten`: the write of at least one was planned or refused
 */
async function syncDnsRecords(context, records) {
  const { cloudflareApi: api, apexDomain } = context;

  const zone = api ? await api.getZoneByName(apexDomain) : null;
  if (!zone) {
    console.log(`      ${chalk.yellow('⚠')} ${api
      ? `No Cloudflare zone for ${chalk.cyan(apexDomain)}: add these records manually (or rerun once the edge service has made the zone):`
      : 'No CLOUDFLARE_TOKEN: add these records manually, then rerun:'}`);
    for (const { type, name, content } of records.map(({ record }) => asCloudflare(record))) {
      console.log(`        ${chalk.cyan(type)} ${name} → ${content}`);
    }
    return { byHand: true, unwritten: false };
  }

  const existing = await listAll(api, `/zones/${zone.id}/dns_records?per_page=5000`);
  let unwritten = false;

  for (const { key, record } of records) {
    const { type, name, content } = asCloudflare(record);
    const match = existing.find((r) => r.type === type && r.name === name);

    if (match?.content === content) {
      console.log(`      ${chalk.dim('→')} ${chalk.dim(key)}: ${chalk.cyan(name)} already in place`);
      continue;
    }

    const written = await change(context, {
      what: `${match ? 'update' : 'create'} ${type} ${name} → ${content}`,
      write: () => (match
        ? api.makeRequest(`/zones/${zone.id}/dns_records/${match.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ type, name, content, ttl: 1, proxied: false }),
        })
        : api.makeRequest(`/zones/${zone.id}/dns_records`, {
          method: 'POST',
          body: JSON.stringify({ type, name, content, ttl: 1, proxied: false, comment: `SendGrid ${key}` }),
        })),
    });
    if (!written) unwritten = true;
  }

  return { byHand: false, unwritten };
}

/**
 * Make an entry SendGrid lacks, write its DNS records, and ask SendGrid to confirm it.
 * A run in a terminal waits for the DNS, any other asks once, and the rerun converges.
 * @param {object} context - Handler context
 * @param {object} spec
 * @param {object} [spec.found] - The entry SendGrid holds, not confirmed yet
 * @param {Function} spec.make - () => the `change` that makes it, called with no `found`
 * @param {string[]} spec.recordKeys - The names SendGrid gives the entry's records
 * @param {Function} spec.validate - (id) => the call that asks SendGrid to look at the records
 * @param {Function} spec.isValid - (answer) => whether that answer confirms the entry
 * @returns {Promise<object|null>} `{ id, valid, manualRecords? }`, or null: planned or refused, so SendGrid was not asked
 */
async function ensureSendGridEntry(context, { found, make, recordKeys, validate, isValid }) {
  const { options = {} } = context;

  if (found) {
    console.log(`      ${chalk.yellow('↻')} SendGrid holds it and has not confirmed it: reconciling its DNS records`);
  }
  const entry = found || (await make())?.answer;
  if (!entry) return null;

  const records = recordKeys
    .map((key) => ({ key, record: entry.dns?.[key] }))
    .filter(({ record }) => record);
  if (records.length === 0) {
    throw new Error(`SendGrid returned no DNS records (${recordKeys.join(', ')})`);
  }

  const { byHand, unwritten } = await syncDnsRecords(context, records);
  // A record that is not there is never confirmed
  if (unwritten) return null;

  // A dry run asks SendGrid for nothing, so to it the entry is not confirmed
  let valid = !options.dryRun && isValid(await validate(entry.id));

  if (!valid && canPrompt(options)) {
    const result = await pollWithSpinner({
      check: async () => {
        try {
          return { done: isValid(await validate(entry.id)) };
        } catch {
          return { done: false };
        }
      },
      intervalMs: 10000,
      message: `Waiting for SendGrid to resolve ${records[0].record.host}`,
      indent: '      ',
      env: options.env,
    });
    valid = result.success;
  }

  if (!valid) {
    console.log(`      ${chalk.yellow('⚠')} Validation pending: DNS is likely still propagating, rerun in a few minutes`);
  }

  return {
    id: entry.id,
    valid,
    ...(byHand && !valid ? { manualRecords: records.map(({ record }) => asCloudflare(record)) } : {}),
  };
}

module.exports = { ensureSendGridEntry };
