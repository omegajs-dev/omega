/**
 * Ensure the zone exists in Cloudflare; for a subdomain project that is the
 * PARENT zone. Creating it is inert until the registrar's nameservers point at
 * it, so a pending zone reports them, and a terminal run polls when the registrar
 * is a manual one.
 *
 * The resolved id goes to `state: { zoneId }` for THIS run's later operations and
 * to config at `edge.providers.cloudflare.zone`, which `omega purge` targets. The
 * resolved value always wins: a stale hand-set id is drift and gets patched.
 */
const chalk = require('chalk').default;
const { openBrowserAndPoll, pollWithSpinner } = require('@omega.js/devkit/flows');
const { cacheRead } = require('../lib/read-cache.js');
const { accountId: resolveAccountId } = require('../lib/account-id.js');
const { keepZone } = require('../lib/run-zone.js');
const { DOMAIN_PROVIDERS, resolveRegistrar } = require('../../domain/lib/providers.js');
const { change } = require('../../../lib/change.js');
const { writeBrandConfig } = require('../../../lib/config-write.js');
const { canPrompt, finishWith } = require('../../../lib/run-gates.js');

const CONFIG_PATH = 'edge.providers.cloudflare.zone';

/**
 * Land the resolved zone id in omega.json5 (drift-gated) and hand back the
 * within-run carry every later operation reads.
 *
 * @param {Object} context - Handler context
 * @param {Object} zone - The resolved Cloudflare zone
 * @returns {Object} The handler's `state` block
 */
function landZoneId(context, zone) {
  if (context.brandConfig.edge?.providers?.cloudflare?.zone !== zone.id) {
    writeBrandConfig(context, { [CONFIG_PATH]: zone.id });
  }

  return { zoneId: zone.id };
}

function reportPending(zone) {
  console.log(`      ${chalk.yellow('⚠')} Zone pending: set these nameservers at your domain registrar:`);
  for (const ns of zone.name_servers || []) {
    console.log(`        ${chalk.cyan(ns)}`);
  }
}

/**
 * Interactive wait for a pending zone: opens the registrar's nameserver page
 * (when domain.providers names one with a known dashboard) and re-reads the
 * zone until Cloudflare reports it active.
 *
 * @returns {Object|null} - The active zone, or null when the wait was skipped or put off
 */
async function waitForActiveZone(context, zone) {
  const { cloudflareApi: api, brandConfig, zoneDomain, options = {} } = context;
  const provider = resolveRegistrar(brandConfig);
  const registrar = DOMAIN_PROVIDERS.registrar[provider];

  // API registrars: the domain service, next in the walk, sets the nameservers and
  // waits for the zone. No provider yet: nothing to open (fresh brand).
  // Non-interactive and dry runs never sit in a poll for a person.
  if (!canPrompt(options) || !provider || registrar?.api) {
    console.log(`      ${chalk.dim(registrar?.api
      ? `The domain service, next in a whole run, sets them at ${provider} and waits for the zone (alone: npx omega manage --service=domain)`
      : `Once they are set, ${finishWith('edge')}`)}`);
    return null;
  }

  const check = async () => {
    const fresh = (await api.makeRequest(`/zones/${zone.id}`)).result;
    return fresh.status === 'active' ? { done: true, result: fresh } : { done: false };
  };

  // provider is user config — unknown registrars poll without a browser step
  const registrarUrl = registrar?.nameserverUrl(zoneDomain);
  const result = registrarUrl
    ? await openBrowserAndPoll({
      url: registrarUrl,
      label: `the ${provider} nameserver settings`,
      promptMessage: `Set the nameservers above at ${provider}.`,
      waitMessage: 'Checking nameservers',
      check,
      intervalMs: 10000,
      indent: '      ',
      env: options.env,
    })
    : await pollWithSpinner({
      check,
      intervalMs: 10000,
      message: 'Checking nameservers',
      indent: '      ',
      env: options.env,
    });

  if (result.success) {
    console.log(`      ${chalk.green('✓')} Nameservers configured: zone is active`);
    return keepZone(context, result.result);
  }

  console.log(`      ${chalk.dim(`⊘ Zone still pending: once it is active, ${finishWith('edge')}`)}`);
  return null;
}

module.exports = async function ensureZone(context) {
  const { cloudflareApi: api, brandRoot, zoneDomain, isSubdomainProject } = context;

  // === READ ===
  // The account comes first: a missing zone is created under it
  const accountId = await resolveAccountId(context, null);

  const allZones = await api.getAllZones();
  const existing = allZones.find((z) => z.name === zoneDomain);
  cacheRead(brandRoot, 'zone', { accountId, zone: existing || null });

  if (existing) {
    console.log(`      ${chalk.green('✓')} Zone exists: ${chalk.cyan(zoneDomain)} ${chalk.dim(`(${existing.status})`)}`);
    console.log(`      ${chalk.dim(`Dashboard: https://dash.cloudflare.com/${accountId}/${zoneDomain}`)}`);
  }

  const zone = existing || await addZone(context, accountId);
  if (!zone) return;
  keepZone(context, zone);

  // A subdomain project waits for the parent zone it added itself, never for the parent brand's
  if (zone.status === 'pending' && !(existing && isSubdomainProject)) {
    reportPending(zone);
    const activeZone = await waitForActiveZone(context, zone);
    return {
      state: landZoneId(context, zone),
      output: { zone: activeZone ? { status: activeZone.status } : { status: 'pending', nameservers: zone.name_servers } },
    };
  }

  return {
    state: landZoneId(context, zone),
    output: { zone: { status: zone.status } },
  };
};

/**
 * Add the zone (the PARENT zone for subdomain projects). It is inert until the registrar
 * points at it, so records under it can land in the same run.
 *
 * @param {Object} context - Handler context
 * @param {string} accountId - The Cloudflare account it is added to
 * @returns {Promise<Object|null>} The new zone, or null when it was planned or refused
 */
async function addZone(context, accountId) {
  const { cloudflareApi: api, zoneDomain, isSubdomainProject } = context;

  if (isSubdomainProject) {
    console.log(`      ${chalk.yellow('⚠')} Parent zone ${chalk.cyan(zoneDomain)} not in Cloudflare yet (subdomain project)`);
  }

  const added = await change(context, {
    what: `add zone ${zoneDomain} to Cloudflare`,
    write: () => api.makeRequest('/zones', {
      method: 'POST',
      body: JSON.stringify({
        account: { id: accountId },
        name: zoneDomain,
        type: 'full',
      }),
    }),
  });

  return added && added.answer.result;
}
