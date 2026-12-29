/**
 * Ensure Firebase Hosting serves the brand's API domains.
 *
 * The default hosting site gets api.{domain}, ONE api domain shared by every web
 * target. The main domain is NOT added: the website hosts elsewhere.
 *
 * A domain is pending until Firebase verifies its DNS records, and Firebase may
 * demand NEW ones mid-poll: the ACME challenge appears once ownership passes.
 * Until then its CNAME stays unproxied. A verified one is proxied only when the
 * zone's TLS coverage reaches the name; else it stays DNS-only and Firebase
 * serves the certificate (docs/manager/edge.md).
 */
const chalk = require('chalk').default;
const { accessTitle, noteMissing } = require('@omega.js/config');
const { pollWithSpinner } = require('@omega.js/devkit/flows');
const { change } = require('../../../lib/change.js');
const { warnPermissions } = require('../../../lib/key-permissions.js');
const { isRefused } = require('../../../lib/refused.js');
const { canPrompt, canWait, finishWith } = require('../../../lib/run-gates.js');
const { DNS_LIMIT_MS } = require('../../../lib/write-when-ready.js');
const { runZone, isActive } = require('../../edge/lib/run-zone.js');
const { alreadyThere } = require('../lib/refusals.js');

module.exports = async function ensureHosting(context) {
  const { firebaseApi: api, cloudflareApi, brandConfig, projectId, domain, apexDomain, isSubdomainProject, options = {} } = context;

  if (brandConfig.cloud?.apiSubdomain === false) {
    console.log(chalk.dim('      ⊘ API subdomain disabled in config, skipping'));
    return {};
  }

  // Cloudflare zone for DNS writes (apex zone covers subdomain projects)
  const zone = cloudflareApi ? await runZone(context, apexDomain) : null;
  if (cloudflareApi && !zone) {
    console.log(`      ${chalk.yellow('⚠')} No Cloudflare zone found for ${chalk.cyan(apexDomain)}`);
    return { status: 'warned', reason: 'no Cloudflare zone for the apex domain', output: { hosting: { note: 'no Cloudflare zone' } } };
  }

  // API domains to ensure. For subdomain projects (app.brand.com) the DNS
  // record names stay relative to the apex zone (api.app, not api).
  const subdomainPrefix = isSubdomainProject ? domain.replace(`.${apexDomain}`, '') : '';
  const apiDomains = [{
    fullDomain: `api.${domain}`,
    recordName: subdomainPrefix ? `api.${subdomainPrefix}` : 'api',
  }];

  // === Hosting site ===
  const sites = await api.listHostingSites(projectId);
  let siteStands = sites.some((s) => s.name?.includes(projectId));

  if (siteStands) {
    console.log(`      ${chalk.green('✓')} Site exists: ${chalk.cyan(projectId)}`);
  } else {
    const made = await change(context, {
      what: `create hosting site ${projectId}`,
      write: () => api.createHostingSite(projectId, projectId),
      known: alreadyThere,
    });
    if (!made && !options.dryRun) return;
    siteStands = Boolean(made);
  }

  // === Custom domains (one pass each) ===
  const results = [];
  const reasons = [];
  for (const apiDomain of apiDomains) {
    // Can the proxy terminate TLS for this name? (No Cloudflare client → moot;
    // the DNS helpers only print manual instructions.)
    const tls = zone
      ? await zoneTlsCoverage(cloudflareApi, zone, apiDomain.fullDomain)
      : { covered: true, via: null };
    const unseen = tls.refused && await tellUnseen(context, zone, apiDomain.fullDomain, tls.refused);
    if (unseen) reasons.push(unseen.reason);

    results.push(await ensureApiDomain(context, zone, apiDomain, { siteStands, tls }));
  }

  // A dry run made none, so there is no site to name
  if (!siteStands) return;

  const pending = results.filter((r) => r.status === 'pending');
  if (pending.length > 0) reasons.push(`${pending.length} API domain(s) not verified yet; ${finishWith('cloud')}`);

  return {
    ...(reasons.length > 0 ? { status: 'warned', reason: reasons.join('; ') } : {}),
    state: { hosting: { siteId: projectId, domains: results } },
  };
};

// ─── TLS coverage (proxy eligibility) ────────────────────────────────────────

/**
 * TLS certificate-host matching: an exact host matches itself; a wildcard
 * (`*.X`) covers exactly ONE label below X — standard certificate semantics,
 * a wildcard never spans two levels.
 */
function certHostMatches(certHost, fullDomain) {
  if (certHost === fullDomain) {
    return true;
  }
  if (!certHost.startsWith('*.')) {
    return false;
  }
  const base = certHost.slice(2);
  return fullDomain.endsWith(`.${base}`)
    && !fullDomain.slice(0, -(base.length + 1)).includes('.');
}

/**
 * Cloudflare Universal SSL (every plan, free included) covers the apex and
 * ONE label below it (*.zone) — never deeper.
 */
function universalSslCovers(fullDomain, zoneName) {
  return fullDomain === zoneName || certHostMatches(`*.${zoneName}`, fullDomain);
}

/**
 * Whether the zone can terminate TLS for fullDomain at the proxy. Universal
 * SSL answers statically; deeper names (api.playground.zone) ask the zone
 * what coverage it ACTUALLY has — plans differ per brand: Total TLS mints a
 * certificate for every proxied hostname, and Advanced certificate packs can
 * carry deeper wildcards. A lookup the zone refuses is an answer, not covered; one
 * the token may not make is none.
 *
 * @returns {Promise<{ covered: boolean|null, via: string|null, refused?: object }>} `covered` is
 *   null when the token may not look, with the client's `refused`: the permission it lacks
 * @throws {Error} Any other failed lookup: taken for not covered, it would take a record off the proxy
 */
async function zoneTlsCoverage(cloudflareApi, zone, fullDomain) {
  if (universalSslCovers(fullDomain, zone.name)) {
    return { covered: true, via: 'universal' };
  }

  try {
    const data = await cloudflareApi.makeRequest(`/zones/${zone.id}/acm/total_tls`);
    if (data.result?.enabled) {
      return { covered: true, via: 'Total TLS' };
    }
  } catch (error) {
    // A free zone has no ACM entitlement, and is refused. A token that may not look is told
    // from it by the next question, which needs the same permission and no entitlement
    if (!isRefused(error.status)) throw error;
  }

  try {
    const data = await cloudflareApi.makeRequest(`/zones/${zone.id}/ssl/certificate_packs`);
    const packs = Array.isArray(data.result) ? data.result : [];
    const pack = packs.find((p) => p.status === 'active'
      && (p.hosts || []).some((host) => certHostMatches(host, fullDomain)));
    if (pack) {
      return { covered: true, via: `the ${pack.type} certificate pack` };
    }
  } catch (error) {
    if (error.refused) return { covered: null, via: null, refused: error.refused };
    if (!isRefused(error.status)) throw error;
  }

  return { covered: false, via: null };
}

/**
 * Tell of the permission without which the zone's certificates stay unseen, for a proxied record
 * alone: nobody can say whether it works, so it is left as it is. Any other stays DNS-only,
 * which works on every plan and with every token.
 *
 * @returns {Promise<{ reason: string }|undefined>} What the step warns of
 */
async function tellUnseen(context, zone, fullDomain, { key, permission }) {
  const { cloudflareApi, options = {} } = context;
  const { env } = options;

  const record = await findDnsRecord(cloudflareApi, zone.id, fullDomain, 'CNAME');
  if (!record?.proxied) return undefined;

  return warnPermissions(accessTitle(key, env), [noteMissing(key, permission, { env })]);
}

/**
 * One reconciliation pass over a single API domain, with what zoneTlsCoverage says of its name.
 * With no site yet, on a dry run, the domain is not there either and is not asked about.
 */
async function ensureApiDomain(context, zone, apiDomain, { siteStands, tls }) {
  const { firebaseApi: api, projectId, options = {} } = context;
  const { fullDomain, recordName } = apiDomain;
  // Only a clear "no certificate" takes a record off the proxy
  const tlsCovered = tls.covered !== false;

  let status = siteStands
    ? await api.checkDomainStatus(projectId, projectId, fullDomain)
    : { verified: false, exists: false };

  // Fully verified — just make sure the CNAME has the right proxy state
  if (status.verified) {
    console.log(`      ${chalk.green('✓')} Domain verified: ${chalk.cyan(fullDomain)}`);
    if (tls.covered === null) {
      console.log(`      ${chalk.dim(`omega may not see whether a certificate covers ${fullDomain} at the proxy: CNAME stays as it is`)}`);
    } else if (!tls.covered) {
      console.log(`      ${chalk.dim(`No certificate covers ${fullDomain} at the proxy (Universal SSL stops at *.${zone.name}; no Total TLS or deeper cert pack on this zone): CNAME stays DNS-only, Firebase serves the certificate`)}`);
    } else if (tls.via && tls.via !== 'universal') {
      console.log(`      ${chalk.dim(`${fullDomain} is deeper than *.${zone.name} but ${tls.via} covers it, proxying`)}`);
    }
    await ensureCname(context, zone, recordName, { proxied: tls.covered, tlsCovered });
    return { domain: fullDomain, status: 'verified' };
  }

  // Soft-deleted → undelete; missing → create. Both then converge as pending.
  if (!status.exists) {
    const { deleted } = status;
    const made = await change(context, {
      what: `${deleted ? 'restore' : 'add'} domain ${fullDomain}`,
      write: () => (deleted
        ? api.undeleteCustomDomain(projectId, projectId, fullDomain)
        : api.createCustomDomain(projectId, projectId, fullDomain)),
      known: alreadyThere,
    });
    if (!made) {
      // The records Firebase asks for are its answer to the claim, so a dry run plans the alias alone
      if (options.dryRun) await ensureCname(context, zone, recordName, { proxied: false, tlsCovered });
      return { domain: fullDomain, status: 'missing' };
    }

    // A claim still running is pending DNS verification, a normal state
    if (made.answer?.pending) {
      console.log(`      ${chalk.dim('→ The claim is pending DNS verification')}`);
    }
    status = await api.checkDomainStatus(projectId, projectId, fullDomain);
  } else {
    console.log(`      ${chalk.yellow('⏳')} Domain pending: ${chalk.cyan(fullDomain)} ${chalk.dim(`(${status.ownershipState || 'ownership pending'}, ${status.hostState || 'host pending'})`)}`);
  }

  // Write the DNS records Firebase requires (TXT ownership + ACME challenge;
  // A/AAAA skipped — the CNAME to {projectId}.web.app replaces them)
  await ensureFirebaseDnsRecords(context, zone, status.requiredDnsUpdates);
  await ensureCname(context, zone, recordName, { proxied: false, tlsCovered });

  // Wait for Firebase to verify: for the DNS of an active zone, since nobody sees a record of
  // any other, or for the person who has to type the records where omega has no zone to write them in
  if ((zone ? isActive(zone) && canWait(options) : canPrompt(options)) && !recordRefused(context)) {
    const verified = await waitForVerification(context, zone, fullDomain, status);
    if (verified) {
      console.log(`      ${chalk.green('✓')} Domain verified: ${chalk.cyan(fullDomain)}`);
      await ensureCname(context, zone, recordName, { proxied: tls.covered, tlsCovered });
      return { domain: fullDomain, status: 'verified' };
    }
  }

  console.log(`      ${chalk.dim('→')} Firebase verifies the domain once its DNS records have spread: ${finishWith('cloud')}`);
  return { domain: fullDomain, status: 'pending' };
}

// Whether Cloudflare refused a record of this step: a domain without it never verifies, so
// nobody waits for one
const recordRefused = (context) => context.changes.some(({ status }) => status === 'failed');

/**
 * Poll Firebase until the domain verifies. Firebase can demand NEW DNS
 * records mid-verification (the ACME challenge appears once ownership
 * passes) — those are written as they show up.
 *
 * @returns {boolean} - Whether the domain reached verified
 */
async function waitForVerification(context, zone, fullDomain, initialStatus) {
  const { firebaseApi: api, projectId, options = {} } = context;
  let lastStates = '';
  let lastDnsUpdateCount = (initialStatus.requiredDnsUpdates || []).length;

  const result = await pollWithSpinner({
    check: async () => {
      // A look that failed says nothing of the domain: ask again
      const status = await api.checkDomainStatus(projectId, projectId, fullDomain).catch(() => null);
      if (!status) return { done: false };

      if (status.verified) {
        return { done: true };
      }

      const dnsUpdates = status.requiredDnsUpdates || [];
      if (dnsUpdates.length > 0 && dnsUpdates.length !== lastDnsUpdateCount) {
        console.log(`        ${chalk.dim('→')} Firebase requires new DNS records, writing...`);
        await ensureFirebaseDnsRecords(context, zone, dnsUpdates);
        if (recordRefused(context)) return { done: true, error: 'a record the domain needs was refused' };
        lastDnsUpdateCount = dnsUpdates.length;
      }

      const states = `${status.ownershipState || 'ownership pending'}, ${status.hostState || 'host pending'}${status.certState ? `, ${status.certState}` : ''}`;
      if (states !== lastStates) {
        console.log(`        ${chalk.dim(`→ ${states}`)}`);
        lastStates = states;
      }

      return { done: false };
    },
    intervalMs: 5000,
    limitMs: zone ? DNS_LIMIT_MS : undefined,
    message: 'Waiting for DNS propagation',
    indent: '        ',
    env: options.env,
  });

  if (result.error) {
    console.log(`      ${chalk.yellow('⚠')} Stopped waiting for ${fullDomain}${chalk.dim(`: ${result.error}`)}`);
  }
  return result.success;
}

// ─── Cloudflare DNS helpers (via the zone-scoped REST endpoints) ─────────────

async function findDnsRecord(cloudflareApi, zoneId, name, type) {
  const data = await cloudflareApi.makeRequest(`/zones/${zoneId}/dns_records?type=${type}&name=${encodeURIComponent(name)}`);
  return data.result?.[0] || null;
}

/**
 * Write Firebase's requiredDnsUpdates into the zone (skipping A/AAAA).
 * Without a Cloudflare client the records are printed for manual setup.
 */
async function ensureFirebaseDnsRecords(context, zone, requiredDnsUpdates) {
  const { cloudflareApi, apexDomain } = context;
  const updates = Array.isArray(requiredDnsUpdates) ? requiredDnsUpdates : [];

  for (const update of updates) {
    const { domainName } = update;
    const records = update.desired?.records || [];

    for (const record of records) {
      const { type, rdata } = record;

      if (type === 'A' || type === 'AAAA') {
        continue;
      }

      if (!cloudflareApi) {
        console.log(`        ${chalk.yellow('→')} Set manually: ${chalk.cyan(type)} ${chalk.cyan(domainName)} → ${rdata}`);
        continue;
      }

      const comment = type === 'TXT' && domainName.includes('_acme-challenge')
        ? 'Firebase SSL certificate verification'
        : 'Firebase Hosting';
      const name = domainName === apexDomain ? apexDomain : domainName.replace(`.${apexDomain}`, '');

      const existing = await findDnsRecord(cloudflareApi, zone.id, domainName, type);
      if (existing?.content === rdata) continue;

      await change(context, {
        what: `${existing ? 'update' : 'create'} ${type} ${domainName}`,
        write: () => (existing
          ? cloudflareApi.makeRequest(`/zones/${zone.id}/dns_records/${existing.id}`, {
            method: 'PATCH',
            body: JSON.stringify({ content: rdata, comment, ttl: 60 }),
          })
          : cloudflareApi.makeRequest(`/zones/${zone.id}/dns_records`, {
            method: 'POST',
            body: JSON.stringify({ type, name, content: rdata, comment, ttl: 60 }),
          })),
      });
    }
  }
}

/**
 * Ensure the CNAME to {projectId}.web.app exists with the desired proxy state
 * (unproxied while verification is pending, proxied once verified). `proxied: null`
 * keeps the state a record has, and makes a new one DNS-only.
 */
async function ensureCname(context, zone, recordName, { proxied: wanted, tlsCovered = true }) {
  const { cloudflareApi, projectId, apexDomain } = context;
  const cnameTarget = `${projectId}.web.app`;
  const fullRecordName = `${recordName}.${apexDomain}`;

  if (!cloudflareApi) {
    console.log(`        ${chalk.yellow('→')} Set manually: ${chalk.cyan('CNAME')} ${chalk.cyan(fullRecordName)} → ${cnameTarget}`);
    return;
  }

  const existing = await findDnsRecord(cloudflareApi, zone.id, fullRecordName, 'CNAME');
  const proxied = wanted ?? Boolean(existing?.proxied);

  // Never un-proxy a working record (verify-cycle flapping), EXCEPT when
  // the zone's TLS coverage can't reach the name, where proxied can never
  // complete a handshake and the record must come back down to DNS-only.
  const needsUpdate = existing
    && (existing.content !== cnameTarget
      || (proxied === true && existing.proxied === false)
      || (proxied === false && existing.proxied === true && !tlsCovered));

  if (existing && !needsUpdate) {
    return;
  }

  await change(context, {
    what: `${existing ? 'update' : 'create'} CNAME ${fullRecordName} → ${cnameTarget} (proxied: ${proxied})`,
    write: () => (existing
      ? cloudflareApi.makeRequest(`/zones/${zone.id}/dns_records/${existing.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ content: cnameTarget, comment: 'Firebase Hosting', ttl: 60, proxied }),
      })
      : cloudflareApi.makeRequest(`/zones/${zone.id}/dns_records`, {
        method: 'POST',
        body: JSON.stringify({ type: 'CNAME', name: recordName, content: cnameTarget, comment: 'Firebase Hosting', ttl: 60, proxied }),
      })),
  });
}

module.exports.universalSslCovers = universalSslCovers;
module.exports.certHostMatches = certHostMatches;
module.exports.zoneTlsCoverage = zoneTlsCoverage;
