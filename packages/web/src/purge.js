/**
 * Cloudflare cache purge — talks to the Cloudflare API directly with the
 * BRAND's own CLOUDFLARE_TOKEN from the .env cascade.
 *
 * Zone resolution: config `edge.providers.cloudflare.zone` wins;
 * otherwise the zone is looked up by the brand URL's apex domain. No token
 * → a clean skip (machine-readable), never a failure — purging is a
 * post-deploy nicety, not a gate.
 */
const fetch = require('wonderful-fetch');
const { brandHost, cloudflareRefusal, defaultAddressReason, refusedCall } = require('@omega.js/config');
const { getApexDomain } = require('@omega.js/config/apex-domain');

const API = 'https://api.cloudflare.com/client/v4';

/** The `errors` of Cloudflare's answer to a failed call, which the fetch helper gives as the message, or null. */
function errorsIn(failure) {
  try {
    return JSON.parse(failure.message).errors ?? null;
  } catch {
    return null;
  }
}

/**
 * Word a call Cloudflare did not do: the permission the token lacks, else Cloudflare's own errors.
 *
 * @param {string} call - `<METHOD> <address>`
 * @param {object[]} errors - The `errors` of its answer
 * @param {object} options - `status` of the answer, and `env` holding the token
 * @returns {Error}
 */
function failedCall(call, errors, { status, env }) {
  const error = new Error(`Cloudflare purge failed: ${errors.length ? JSON.stringify(errors) : 'unknown error'}`);
  const said = cloudflareRefusal(status, errors);

  return said ? refusedCall(error, { key: 'CLOUDFLARE_TOKEN', call, said, env }) : error;
}

/**
 * Purge the site's Cloudflare zone cache (purge_everything).
 *
 * @param {object} options
 * @param {object} options.config - resolved web config (edge.providers.cloudflare.zone, brand.url)
 * @param {string} [options.token] - Cloudflare API token (default: the env's CLOUDFLARE_TOKEN)
 * @param {object} [options.env] - the environment holding that token (default: process.env)
 * @param {boolean} [options.dryRun] - resolve + plan, send nothing
 * @param {function} [options.fetcher] - injection point for tests (default: wonderful-fetch)
 * @returns {Promise<{ status: 'purged'|'planned'|'skipped', reason?: string, zone?: string, zoneName?: string }>}
 * @throws {Error} When Cloudflare refuses: the line of the permission the token lacks, or its own errors
 */
async function purgeZoneCache(options) {
  const { config, dryRun = false, fetcher = fetch, env = process.env } = options;
  const token = options.token !== undefined ? options.token : env.CLOUDFLARE_TOKEN;

  if (!token) {
    return { status: 'skipped', reason: 'no CLOUDFLARE_TOKEN in the env cascade' };
  }

  const headers = { Authorization: `Bearer ${token}` };
  // A line names the page by how the token starts, so it reads the one that was used
  const tokenEnv = { ...env, CLOUDFLARE_TOKEN: token };
  const ask = async (method, route, body) => {
    try {
      return await fetcher(`${API}${route}`, { method, response: 'json', headers, ...(body ? { body } : {}) });
    } catch (failure) {
      const errors = errorsIn(failure);
      if (!errors) throw failure;
      throw failedCall(`${method.toUpperCase()} ${route}`, errors, { status: failure.status, env: tokenEnv });
    }
  };

  // Zone id: explicit config wins; otherwise look it up by apex domain
  let zone = config.edge && config.edge.providers && config.edge.providers.cloudflare && config.edge.providers.cloudflare.zone;
  let zoneName = null;
  if (!zone) {
    const pagesReason = defaultAddressReason(config.brand && config.brand.url);
    if (pagesReason) {
      return { status: 'skipped', reason: pagesReason };
    }
    const apex = getApexDomain(brandHost(config.brand && config.brand.url));
    if (!apex) {
      return { status: 'skipped', reason: 'no edge.providers.cloudflare.zone in config and no brand.url to derive the zone from' };
    }
    const lookup = await ask('get', `/zones?name=${apex}`);
    const match = lookup && lookup.result && lookup.result[0];
    if (!match) {
      return { status: 'skipped', reason: `no Cloudflare zone named ${apex} visible to this token` };
    }
    zone = match.id;
    zoneName = match.name;
  }

  if (dryRun) {
    return { status: 'planned', zone, zoneName };
  }

  const route = `/zones/${zone}/purge_cache`;
  const result = await ask('post', route, { purge_everything: true });

  if (!result || result.success !== true) {
    throw failedCall(`POST ${route}`, (result && result.errors) || [], { env: tokenEnv });
  }

  return { status: 'purged', zone, zoneName };
}

module.exports = { purgeZoneCache };
