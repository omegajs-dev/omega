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
const { DOMAIN_PROVIDERS, resolveRegistrar } = require('../../domain/lib/providers.js');
const { writeBrandConfig } = require('../../../lib/config-write.js');
const { canPrompt, dryRunPlan } = require('../../../lib/run-gates.js');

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
  console.log(`      ${chalk.yellow('⚠')} Zone pending — set these nameservers at your domain registrar:`);
  for (const ns of zone.name_servers || []) {
    console.log(`        ${chalk.cyan(ns)}`);
  }
}

/**
 * Interactive wait for a pending zone: opens the registrar's nameserver page
 * (when domain.providers names one with a known dashboard) and re-reads the
 * zone until Cloudflare reports it active.
 *
 * @returns {Object|null} - The active zone, or null (deferred/skipped —
 *   the caller returns its pending shape)
 */
async function waitForActiveZone(context, zone) {
  const { cloudflareApi: api, brandConfig, zoneDomain, options = {} } = context;
  const provider = resolveRegistrar(brandConfig);
  const registrar = DOMAIN_PROVIDERS.registrar[provider];

  // API registrars: the domain service sets the nameservers right after this
  // service. No provider yet: nothing to open (fresh brand). Non-interactive
  // and dry runs never sit in a poll.
  if (!canPrompt(options) || !provider || registrar?.api) {
    console.log(`      ${chalk.dim('Rerun after the nameservers propagate (the domain service automates this for API registrars).')}`);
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
    console.log(`      ${chalk.green('✓')} Nameservers configured — zone is active`);
    return result.result;
  }

  console.log(`      ${chalk.dim('⊘ Zone still pending — rerun to check again later')}`);
  return null;
}

module.exports = async function ensureZone(context) {
  const { cloudflareApi: api, brandRoot, zoneDomain, isSubdomainProject, options = {} } = context;

  // === READ ===
  // The account comes first: a missing zone is created under it
  const accountId = await resolveAccountId(context, null);

  const allZones = await api.getAllZones();
  let zone = allZones.find((z) => z.name === zoneDomain);
  cacheRead(brandRoot, 'zone', { accountId, zone: zone || null });

  if (zone) {
    console.log(`      ${chalk.green('✓')} Zone exists: ${chalk.cyan(zoneDomain)} ${chalk.dim(`(${zone.status})`)}`);
    console.log(`      ${chalk.dim(`Dashboard: https://dash.cloudflare.com/${accountId}/${zoneDomain}`)}`);

    if (zone.status === 'pending' && !isSubdomainProject) {
      reportPending(zone);
      const activeZone = await waitForActiveZone(context, zone);
      if (!activeZone) {
        return {
          state: landZoneId(context, zone),
          output: { zone: { status: 'pending', nameservers: zone.name_servers } },
        };
      }
      zone = activeZone;
    }

    return {
      state: landZoneId(context, zone),
      output: { zone: { status: zone.status } },
    };
  }

  // === WRITE: create the zone (the PARENT zone for subdomain projects —
  // inert until the registrar points at it, so records under the subdomain
  // can land in the same run) ===
  if (isSubdomainProject) {
    console.log(`      ${chalk.yellow('⚠')} Parent zone ${chalk.cyan(zoneDomain)} not in Cloudflare yet — creating it (subdomain project)`);
  }

  if (options.dryRun) {
    return dryRunPlan(`add zone ${zoneDomain} to Cloudflare`, { status: 'success', output: { zone: { planned: 'create' } } });
  }

  console.log(`      Adding zone ${chalk.cyan(zoneDomain)} to Cloudflare...`);

  const response = await api.makeRequest('/zones', {
    method: 'POST',
    body: JSON.stringify({
      account: { id: accountId },
      name: zoneDomain,
      type: 'full',
    }),
  });

  zone = response.result;

  console.log(`      ${chalk.green('✓')} Zone added ${chalk.dim(`(${zone.id})`)}`);

  if (zone.status === 'pending') {
    reportPending(zone);
    const activeZone = await waitForActiveZone(context, zone);
    if (!activeZone) {
      return {
        state: landZoneId(context, zone),
        output: { zone: { created: true, status: 'pending', nameservers: zone.name_servers } },
      };
    }
    zone = activeZone;
  }

  return {
    state: landZoneId(context, zone),
    output: { zone: { created: true, status: zone.status } },
  };
};
