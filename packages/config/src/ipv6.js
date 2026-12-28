/**
 * The one short spelling of an IPv6 address, which has many. Two of them are the same address
 * when they are spelled alike here. Stdlib-only (the global `URL`), on its own subpath.
 */

/**
 * An IPv6 address as the URL parser writes it: small letters, zeros left out, no dotted end.
 * @param {string} address - An IPv6 address in any spelling (`2001:DB8::1`, `::ffff:203.0.113.7`).
 * @returns {string} e.g. `2001:db8::1`
 */
function shortIPv6(address) {
  return new URL(`http://[${address}]`).hostname.slice(1, -1);
}

module.exports = { shortIPv6 };
