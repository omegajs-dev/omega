/**
 * The ONE home of "this computer itself": the hosts a native program's own
 * listener answers a browser on (RFC 8252 §7.3), at whatever port it bound. The
 * return address check reads it, @omega.js/web's `/token` page, which hands a
 * sign-in to the program behind such an address, and @omega.js/desktop's gate on
 * remote content, which takes plain `http` from a local dev server alone.
 */

// As `URL.hostname` spells them: an IPv6 host keeps its brackets.
const LOOPBACK_HOSTS = ['localhost', '127.0.0.1', '[::1]'];

/**
 * Whether an address is one on this computer.
 *
 * @param {URL} url - The parsed address
 * @returns {boolean}
 */
export function isLoopback(url) {
  return LOOPBACK_HOSTS.includes(url.hostname);
}
