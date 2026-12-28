/**
 * Client info: the one reader over the request headers for everything known about the
 * caller: the address, the place (Cloudflare's headers, else Hosting's) and the client traits
 * (user agent, language, platform, mobile, origin URL). Google sets no `x-appengine-*`
 * header, so none is read.
 *
 * The Context splits getClient()'s result into request.geolocation and request.client.
 */
const { EDGE_KEY_HEADER, VISITOR_HEADER, edgeKeys } = require('@omega.js/config/edge-key');
const { isAddress, proxyOf } = require('../helpers/address.js');
const safeCompare = require('../helpers/safe-compare.js');

// What the brand's Cloudflare zone sets on a request, for the backend alone
const EDGE_HEADERS = [EDGE_KEY_HEADER, VISITOR_HEADER];

/**
 * Everything the headers tell of the caller.
 * @param {object} [headers] - The request's headers.
 * @param {object} [req] - The request, for its address.
 * @param {object} [options]
 * @param {string} [options.edgeKey] - The backend's OMEGA_EDGE_KEY line, one key or two.
 * @returns {object} `ip` and `addressFrom`, who named it: 'edge' (the brand's zone), 'google',
 *   'claimed' (Cloudflare's header, on a backend with no key), or null with no address;
 *   `edgeKey`: 'none' (this backend holds no key), 'missing' (the request brought none that
 *   fits) or 'valid'; the place and the client traits.
 */
function getClient(headers, req, { edgeKey } = {}) {
  headers = headers || {};

  return {
    ...addressOf(headers, edgeKeys(edgeKey)),

    continent: first(headers['cf-ipcontinent']),

    country: first(
      headers['cf-ipcountry']
      || headers['x-country-code']
    ),

    region: first(headers['cf-region']),

    city: first(headers['cf-ipcity']),

    latitude: parseFloat(first(headers['cf-iplatitude'] || '0')),

    longitude: parseFloat(first(headers['cf-iplongitude'] || '0')),

    userAgent: trimmed(headers['user-agent']),

    language: trimmed(
      headers['accept-language']
      || headers['x-orig-accept-language']
    ),

    platform: headers['sec-ch-ua-platform']
      ? headers['sec-ch-ua-platform'].replace(/"/ig, '').trim()
      : null,

    // Will be ?0 if false or ?1 if true
    mobile: ['1', 'true', true].includes((headers['sec-ch-ua-mobile'] || '').replace(/\?/ig, '')),

    url: trimmed(
      // Origin header (most reliable for CORS requests)
      headers['origin']

      // Fallback to referrer/referer
      || headers['referrer']
      || headers['referer']

      // Reconstruct from host and path if available
      || (headers['host'] ? `https://${headers['host']}${req?.originalUrl || req?.url || ''}` : null)
    ),
  };
}

/**
 * The caller's address: the zone's own header beside the brand's key, else the one Google saw.
 * With no key, one of Cloudflare's addresses gives way to the visitor Cloudflare names.
 * @param {object} headers - The request's headers.
 * @param {string[]} keys - The brand's keys, none for a brand without one.
 * @returns {{ ip: string|null, addressFrom: string|null, edgeKey: string }}
 */
function addressOf(headers, keys) {
  const isKnown = keys.some((key) => safeCompare(headers[EDGE_KEY_HEADER], key));
  const missing = keys.length ? 'missing' : 'none';
  const edgeKey = isKnown ? 'valid' : missing;
  const visitor = trimmed(headers[VISITOR_HEADER]);

  if (isKnown && isAddress(visitor)) {
    return { ip: visitor, addressFrom: 'edge', edgeKey };
  }

  const ip = seenByGoogle(headers['x-forwarded-for']);
  const claimed = trimmed(headers['cf-connecting-ip']);

  if (!keys.length && proxyOf(ip) === 'cloudflare' && isAddress(claimed)) {
    return { ip: claimed, addressFrom: 'claimed', edgeKey };
  }

  return { ip, addressFrom: ip ? 'google' : null, edgeKey };
}

/**
 * The address Google saw. Google writes the last entry; when that is a machine of its own, the
 * request came through Hosting, which writes the caller's just before it.
 * @param {string} [forwarded] - The `x-forwarded-for` header.
 * @returns {string|null} Null when the entry is no address.
 */
function seenByGoogle(forwarded) {
  const entries = `${forwarded || ''}`.split(',').map((entry) => entry.trim()).filter(Boolean);
  const last = entries.at(-1);
  const seen = proxyOf(last) === 'google' ? entries.at(-2) || last : last;

  return isAddress(seen) ? seen : null;
}

/**
 * Take the zone's headers off a request once they are read, so no route, schema, hook or log
 * line ever holds the key.
 * @param {object} req - The request, changed in place.
 */
function takeOffEdgeHeaders(req) {
  // Node makes the first two from the raw list as they are first read, so they are read before
  // it gets shorter
  const { headers = {}, headersDistinct = {}, rawHeaders = [] } = req;

  for (const name of EDGE_HEADERS) {
    delete headers[name];
    delete headersDistinct[name];
  }

  // A name and its value, side by side in one list
  for (let i = rawHeaders.length - 2; i >= 0; i -= 2) {
    if (EDGE_HEADERS.includes(rawHeaders[i].toLowerCase())) {
      rawHeaders.splice(i, 2);
    }
  }
}

// Multi-value headers (comma-joined proxies) resolve to their first entry
function first(value) {
  return value ? value.split(',')[0].trim() : null;
}

function trimmed(value) {
  return value ? value.trim() : null;
}

module.exports = { getClient, takeOffEdgeHeaders };
