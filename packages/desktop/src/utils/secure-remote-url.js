/**
 * isSecureRemoteUrl(url) — transport gate for the remote code/config lanes
 * (lib/remote-scripts.js, lib/remote-config.js), which execute or apply
 * network-fetched content. Only `https:` passes; `http:` is allowed solely
 * for loopback hosts so local dev servers keep working. Unparseable URLs
 * fail closed.
 *
 * @param {string} url - The resolved fetch URL.
 * @returns {boolean} True when the URL is safe to fetch remote content from.
 */
const { isLoopback } = require('@omega.js/client/modules/loopback.js');

function isSecureRemoteUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch (e) {
    return false;
  }

  if (parsed.protocol === 'https:') return true;
  return parsed.protocol === 'http:' && isLoopback(parsed);
}

module.exports = { isSecureRemoteUrl };
