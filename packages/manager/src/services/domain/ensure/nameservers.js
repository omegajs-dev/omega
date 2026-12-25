/**
 * Ensure the registrar's nameservers point to Cloudflare: set through the API
 * where the registrar has one. For a manual registrar an active zone proves they
 * are set, and a pending one prints the values and warns.
 *
 * A domain splits by the public suffix list, never by its last dot: that breaks
 * a multi-part TLD (mybrand.co.uk).
 */
const chalk = require('chalk').default;
const psl = require('psl');
const { getApexDomain } = require('@omega.js/config/apex-domain');
const { pollWithSpinner } = require('@omega.js/devkit/flows');
const { change } = require('../../../lib/change.js');
const { canPrompt } = require('../../../lib/run-gates.js');
const { API_ACCESS_URL, isWhitelistError } = require('../lib/namecheap-api.js');
const { walkWhitelist } = require('../lib/whitelist-walkthrough.js');
const { DOMAIN_PROVIDERS } = require('../lib/providers.js');

// A freshly created zone gets its nameservers within seconds; a zone still
// bare after this many reads is not going to fill in while we watch.
const ZONE_NS_READS = 6;
const ZONE_NS_INTERVAL_MS = 5000;

/** The unreadable-nameservers warn — the registrar side steps aside for a run. */
const warnedRead = (message) => ({
  status: 'warned',
  reason: 'could not read the nameservers at Namecheap',
  output: { nameservers: { error: message } },
});

/**
 * The read failed for something the whitelist walk cannot fix — name it, point
 * at the likeliest cause, and step aside. The walk's own recheck failure lands
 * here too, so the hint stays reachable on that branch.
 */
function warnUnreadable(message) {
  console.log(`      ${chalk.yellow('⚠')} Could not read nameservers at Namecheap${chalk.dim(`: ${message}`)}`);
  console.log(`      ${chalk.dim('→')} Domain not in your Namecheap account yet (not purchased?). Rerun after purchase.`);
  return warnedRead(message);
}

module.exports = async function ensureNameservers(context) {
  const { cloudflareApi, domain, provider, options = {} } = context;

  // Nameservers live at the REGISTRABLE domain — for subdomain projects
  // (playground.omegajs.dev) that's the parent (omegajs.dev): the zone the
  // cloudflare service manages, and the domain the registrar actually holds.
  const zoneName = getApexDomain(domain);
  if (zoneName !== domain) {
    console.log(`      ${chalk.dim(`Subdomain project: managing nameservers for parent ${zoneName}`)}`);
  }

  // === READ: Cloudflare's assigned nameservers ===
  let zone = await cloudflareApi.getZoneByName(zoneName);

  if (!zone) {
    console.log(`      ${chalk.yellow('⚠')} No Cloudflare zone found for ${chalk.cyan(zoneName)}: rerun once the cloudflare service creates it`);
    return { status: 'warned', reason: 'no Cloudflare zone found for the zone', output: { nameservers: { note: 'no Cloudflare zone found' } } };
  }

  // A zone created earlier in THIS walk (the edge service) may still be
  // initializing — wait for its nameservers instead of leaving the registrar
  // to a second run. Bounded: the poll gives up on its own.
  if ((zone.name_servers || []).length === 0 && canPrompt(options)) {
    zone = await waitForAssignedNameservers(cloudflareApi, zoneName, zone, options);
  }

  const required = [...(zone.name_servers || [])].sort();

  if (required.length === 0) {
    console.log(`      ${chalk.yellow('⚠')} Zone exists but has no assigned nameservers yet (still initializing): rerun`);
    return { status: 'warned', reason: 'the zone has no assigned nameservers yet', output: { nameservers: { note: 'zone has no assigned nameservers yet' } } };
  }

  console.log(`      ${chalk.dim('→')} Cloudflare nameservers: ${required.map((ns) => chalk.cyan(ns)).join(', ')}`);

  if (DOMAIN_PROVIDERS.registrar[provider]?.api) {
    return await ensureRegistrarNameservers(context, zoneName, required);
  }

  // === Manual registrars — no read API, but the zone status is proof enough:
  // an active zone means the nameservers already point to Cloudflare
  if (zone.status === 'active') {
    console.log(`      ${chalk.green('✓')} Zone is active: nameservers already pointing to Cloudflare`);
    return { output: { nameservers: { alreadySet: true } } };
  }

  console.log(`      ${chalk.yellow('⚠')} ${provider} requires manual nameserver configuration`);
  console.log(`      Set these nameservers at your registrar:`);
  for (const ns of required) {
    console.log(`        ${chalk.cyan(ns)}`);
  }

  return { status: 'warned', reason: `${provider} requires manual nameserver configuration`, output: { nameservers: { manual: true, provider, required } } };
};

/**
 * Re-read the zone until Cloudflare has assigned its nameservers, bounded to
 * ZONE_NS_READS attempts (ENTER checks now, `s` skips).
 *
 * @returns {Promise<object>} - The zone: the assigned one, or the bare zone
 *   handed in when the wait ran out or was skipped.
 */
async function waitForAssignedNameservers(api, zoneName, zone, { env } = {}) {
  let reads = 0;
  let assigned = null;

  const result = await pollWithSpinner({
    check: async () => {
      reads += 1;
      const fresh = await api.getZoneByName(zoneName);
      if ((fresh?.name_servers || []).length > 0) {
        assigned = fresh;
        return { done: true };
      }
      return reads >= ZONE_NS_READS ? { done: true, error: 'still initializing' } : { done: false };
    },
    intervalMs: ZONE_NS_INTERVAL_MS,
    message: `Waiting for Cloudflare to assign nameservers for ${zoneName}`,
    indent: '      ',
    env,
  });

  return result.success && assigned ? assigned : zone;
}

/**
 * Point a domain at Cloudflare through the registrar's API.
 *
 * @param {object} context - Handler context
 * @param {string} domain - The registrable domain
 * @param {string[]} required - Cloudflare's nameservers, sorted
 * @returns {Promise<object|undefined>} The step's warned return when they cannot be read,
 *   the proof when they stand already, or nothing: the change answers for itself
 */
async function ensureRegistrarNameservers(context, domain, required) {
  const { registrarApi: api, options = {} } = context;
  const { sld, tld } = psl.parse(domain);

  // Read current nameservers. Fails for domains not in the Namecheap account
  // (e.g. not purchased yet) — warn instead of failing the brand.
  console.log(`      ${chalk.dim('→')} Checking current nameservers at Namecheap...`);
  let current;
  try {
    current = await api.getDns(sld, tld);
  } catch (error) {
    // The IP-whitelist rejection is the ONE read failure this walk can fix in
    // place: open the API access page, then recheck the refused read.
    if (!isWhitelistError(error)) {
      return warnUnreadable(error.message);
    }

    const recovered = await walkWhitelist(error, () => api.getDns(sld, tld), options);
    if (recovered.error) {
      // The recheck cleared the whitelist and failed for its own reason — that
      // error is the one to report; the pre-walk rejection is stale.
      return warnUnreadable(recovered.error);
    }
    if (!recovered.success) {
      return warnedRead(error.message);
    }
    current = recovered.result;
  }

  const currentNs = [...current.nameservers].sort();
  const alreadySet = required.length === currentNs.length
    && required.every((ns, i) => ns === currentNs[i]);

  if (alreadySet) {
    console.log(`      ${chalk.green('✓')} Nameservers already pointing to Cloudflare`);
    return { output: { nameservers: { alreadySet: true } } };
  }

  console.log(`      ${chalk.dim('→')} Current: ${currentNs.join(', ') || '(default/none)'}`);

  await change(context, {
    what: `set Cloudflare's nameservers for ${domain} at Namecheap (${required.join(', ')})`,
    write: () => api.setCustomNameservers(sld, tld, required),
    known: (error) => (isWhitelistError(error)
      ? `Namecheap does not allow this computer: add its address under "Whitelisted IPs" at ${API_ACCESS_URL}, then rerun`
      : undefined),
  });
}
