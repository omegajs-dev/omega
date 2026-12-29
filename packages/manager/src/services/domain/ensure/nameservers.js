/**
 * Ensure the registrar's nameservers point to Cloudflare: set through the API
 * where the registrar has one, and then the run waits until Cloudflare calls the
 * zone active. It waits for the domain here and nowhere else: later steps go by what
 * this one saw. For a manual registrar an active zone proves they are set, and a
 * pending one prints the values and warns.
 *
 * A domain splits by the public suffix list, never by its last dot: that breaks
 * a multi-part TLD (mybrand.co.uk).
 */
const chalk = require('chalk').default;
const psl = require('psl');
const { getApexDomain } = require('@omega.js/config/apex-domain');
const { pollWithSpinner } = require('@omega.js/devkit/flows');
const { change } = require('../../../lib/change.js');
const { canWait, finishWith } = require('../../../lib/run-gates.js');
const { DNS_LIMIT_MS } = require('../../../lib/write-when-ready.js');
const { keepZone, isActive } = require('../../edge/lib/run-zone.js');
const { API_ACCESS_URL, isWhitelistError } = require('../lib/namecheap-api.js');
const { walkWhitelist } = require('../lib/whitelist-walkthrough.js');
const { DOMAIN_PROVIDERS } = require('../lib/providers.js');

/** The unreadable-nameservers warn: the registrar side steps aside for a run. `left` is what finishes it, where that is known. */
const warnedRead = (message, left = '') => ({
  status: 'warned',
  reason: `could not read the nameservers at Namecheap${left}`,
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
  const { cloudflareApi, domain, provider } = context;

  // Nameservers live at the REGISTRABLE domain — for subdomain projects
  // (playground.omegajs.dev) that's the parent (omegajs.dev): the zone the
  // cloudflare service manages, and the domain the registrar actually holds.
  const zoneName = getApexDomain(domain);
  if (zoneName !== domain) {
    console.log(`      ${chalk.dim(`Subdomain project: managing nameservers for parent ${zoneName}`)}`);
  }

  // === READ: Cloudflare's assigned nameservers === a look of this step's own, since the
  // rest of the run goes by it
  const found = await cloudflareApi.getZoneByName(zoneName);

  if (!found) {
    console.log(`      ${chalk.yellow('⚠')} No Cloudflare zone found for ${chalk.cyan(zoneName)}: the edge service makes it, then ${finishWith('domain')}`);
    return { status: 'warned', reason: `no Cloudflare zone found for the zone: the edge service makes it, then ${finishWith('domain')}`, output: { nameservers: { note: 'no Cloudflare zone found' } } };
  }

  // A zone created earlier in THIS walk (the edge service) may still be
  // initializing: wait for its nameservers instead of leaving the registrar
  // to a second run
  const zone = await waitForZone(context, keepZone(context, found), {
    isReady: ({ name_servers: servers }) => (servers || []).length > 0,
    message: `Waiting for Cloudflare to assign nameservers for ${zoneName}`,
  });

  const required = [...(zone.name_servers || [])].sort();

  if (required.length === 0) {
    console.log(`      ${chalk.yellow('⚠')} Zone exists but has no assigned nameservers yet (still initializing): ${finishWith('domain')}`);
    return { status: 'warned', reason: `the zone has no assigned nameservers yet; ${finishWith('domain')}`, output: { nameservers: { note: 'zone has no assigned nameservers yet' } } };
  }

  console.log(`      ${chalk.dim('→')} Cloudflare nameservers: ${required.map((ns) => chalk.cyan(ns)).join(', ')}`);

  if (DOMAIN_PROVIDERS.registrar[provider]?.api) {
    return await ensureRegistrarNameservers(context, zone, required);
  }

  // === Manual registrars: no read API, but the zone status is proof enough:
  // an active zone means the nameservers already point to Cloudflare
  if (isActive(zone)) {
    console.log(`      ${chalk.green('✓')} Zone is active: nameservers already pointing to Cloudflare`);
    return { output: { nameservers: { alreadySet: true } } };
  }

  console.log(`      ${chalk.yellow('⚠')} ${provider} requires manual nameserver configuration`);
  console.log(`      Set these nameservers at your registrar:`);
  for (const ns of required) {
    console.log(`        ${chalk.cyan(ns)}`);
  }
  console.log(`      ${chalk.dim('→')} Once they are set, ${finishWith('domain')}`);

  return { status: 'warned', reason: `${provider} requires manual nameserver configuration; once they are set, ${finishWith('domain')}`, output: { nameservers: { manual: true, provider, required } } };
};

/**
 * Look at the zone again until it is ready, up to the limit (ENTER looks now, `s` skips), and
 * keep it for the rest of the run.
 *
 * @param {object} context - Handler context
 * @param {object} zone - The zone as it is now: a ready one costs no look
 * @param {object} spec
 * @param {Function} spec.isReady - (zone) => whether the wait is over
 * @param {string} spec.message - What the wait is for, shown meanwhile
 * @returns {Promise<object>} The zone as Cloudflare showed it last, ready or not
 */
async function waitForZone(context, zone, { isReady, message }) {
  const { cloudflareApi: api, options = {} } = context;
  if (isReady(zone) || !canWait(options)) return zone;

  let seen = zone;
  await pollWithSpinner({
    check: async () => {
      // A look that failed says nothing of the zone: ask again
      seen = await api.getZoneByName(zone.name).catch(() => null) ?? seen;
      return { done: isReady(seen) };
    },
    intervalMs: 5000,
    limitMs: DNS_LIMIT_MS,
    message,
    indent: '      ',
    env: options.env,
  });

  return keepZone(context, seen);
}

/**
 * See the zone active, now that its nameservers stand at the registrar.
 *
 * @param {object} context - Handler context
 * @param {object} zone - The zone as it is now
 * @returns {Promise<object>} The step's return: warned when Cloudflare has not called the zone active in time
 */
async function ensureActive(context, zone) {
  const { cloudflareApi: api, options } = context;

  // Cloudflare looks by itself too, at longer and longer intervals, so a refusal of this one
  // (a free zone's second in an hour) is no failure
  if (!isActive(zone) && canWait(options)) {
    await api.checkActivation(zone.id).catch(() => null);
  }

  const seen = await waitForZone(context, zone, {
    isReady: isActive,
    message: `Waiting for Cloudflare to see the nameservers of ${zone.name}`,
  });
  const output = { nameservers: { zone: seen.status } };

  if (isActive(seen)) {
    console.log(`      ${chalk.green('✓')} Zone is active: Cloudflare serves ${chalk.cyan(zone.name)}`);
    return { output };
  }

  const reason = `the nameservers are set, and Cloudflare does not call the zone active yet; ${finishWith('domain')}`;
  console.log(`      ${chalk.yellow('⚠')} Still waiting: ${reason}`);
  return { status: 'warned', reason, output };
}

/**
 * Point a domain at Cloudflare through the registrar's API, and wait for its zone.
 *
 * @param {object} context - Handler context
 * @param {object} zone - The zone of the registrable domain
 * @param {string[]} required - Cloudflare's nameservers, sorted
 * @returns {Promise<object|undefined>} The step's warned return when they cannot be read,
 *   ensureActive's once they stand, or nothing: the change that did not go through answers for itself
 */
async function ensureRegistrarNameservers(context, zone, required) {
  const { name: domain } = zone;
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
      return warnedRead(error.message, `, which does not allow this computer; once it does, ${finishWith('domain')}`);
    }
    current = recovered.result;
  }

  const currentNs = [...current.nameservers].sort();
  const alreadySet = required.length === currentNs.length
    && required.every((ns, i) => ns === currentNs[i]);

  if (alreadySet) {
    console.log(`      ${chalk.green('✓')} Nameservers already pointing to Cloudflare`);
    return ensureActive(context, zone);
  }

  console.log(`      ${chalk.dim('→')} Current: ${currentNs.join(', ') || '(default/none)'}`);

  const made = await change(context, {
    what: `set Cloudflare's nameservers for ${domain} at Namecheap (${required.join(', ')})`,
    write: () => api.setCustomNameservers(sld, tld, required),
    known: (error) => (isWhitelistError(error)
      ? `Namecheap does not allow this computer: add its address under "Whitelisted IPs" at ${API_ACCESS_URL}, then ${finishWith('domain')}`
      : undefined),
  });
  if (made) return ensureActive(context, zone);
}
