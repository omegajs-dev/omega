/**
 * Client info — one reader over the request headers for everything we know
 * about the caller: geolocation (Cloudflare's headers, else Hosting's) and
 * client traits (user agent, language, platform, mobile, origin URL). Google sets
 * no `x-appengine-*` header, so one that arrives is the caller's own word.
 *
 * init() splits getClient()'s result into request.geolocation + request.client.
 */

function getClient(headers, req) {
  headers = headers || {};

  return {
    ip: first(
      // these are present for cloudflare requests (11/21/2020)
      headers['cf-connecting-ip']
      || headers['fastly-temp-xff']

      // these are present for non-cloudflare requests (11/21/2020)
      || headers['x-forwarded-for']
    ),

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

// Multi-value headers (comma-joined proxies) resolve to their first entry
function first(value) {
  return value ? value.split(',')[0].trim() : null;
}

function trimmed(value) {
  return value ? value.trim() : null;
}

module.exports = { getClient };
