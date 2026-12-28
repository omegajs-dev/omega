/**
 * IP addresses: whether a text is one, the network it belongs to, and whose machine it is
 * when it is one of Google's or Cloudflare's own. The readers are context/client-info.js,
 * which finds the caller's address, and services/usage.js, which counts by the network.
 */
const net = require('node:net');
const { shortIPv6 } = require('@omega.js/config/ipv6');

// Google's own machines, never a customer's: the blocks that stand whole in
// gstatic.com/ipranges/goog.json and have no part in cloud.json. Hosting passes a request on
// from one of them.
const GOOGLE = blockList([
  '64.233.160.0/19', '66.102.0.0/20', '66.249.64.0/19', '72.14.192.0/18', '74.125.0.0/16',
  '108.177.0.0/17', '142.250.0.0/15', '172.217.0.0/16', '172.253.0.0/16', '173.194.0.0/16',
  '192.178.0.0/15', '209.85.128.0/17', '216.58.192.0/19', '216.239.32.0/19',
  '2001:4860::/32', '2404:6800::/32', '2607:f8b0::/32', '2800:3f0::/32', '2a00:1450::/32', '2c0f:fb50::/32',
]);

// Cloudflare's: api.cloudflare.com/client/v4/ips
const CLOUDFLARE = blockList([
  '173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22', '141.101.64.0/18',
  '108.162.192.0/18', '190.93.240.0/20', '188.114.96.0/20', '197.234.240.0/22', '198.41.128.0/17',
  '162.158.0.0/15', '104.16.0.0/13', '104.24.0.0/14', '172.64.0.0/13', '131.0.72.0/22',
  '2400:cb00::/32', '2606:4700::/32', '2803:f800::/32', '2405:b500::/32', '2405:8100::/32', '2a06:98c0::/29', '2c0f:f248::/32',
]);

function blockList(blocks) {
  const list = new net.BlockList();

  for (const block of blocks) {
    const [start, prefix] = block.split('/');
    list.addSubnet(start, Number(prefix), familyOf(start));
  }

  return list;
}

function familyOf(address) {
  return net.isIPv6(address) ? 'ipv6' : 'ipv4';
}

/**
 * Whether a text is one IP address and nothing more. One with a zone (`fe80::1%eth0`) names a
 * device on its own machine, never a caller.
 * @param {*} text - What a header holds.
 * @returns {boolean}
 */
function isAddress(text) {
  return typeof text === 'string' && net.isIP(text) !== 0 && !text.includes('%');
}

/**
 * The network one caller has to themselves: an IPv4 address whole, an IPv6 one by its first
 * 64 bits (`2001:db8:1:2::`), and an IPv4 address written as IPv6 as the IPv4 one it is.
 * @param {string} address - An address. Any other text is its own network.
 * @returns {string}
 */
function networkOf(address) {
  if (!isAddress(address) || !net.isIPv6(address)) {
    return address;
  }

  const groups = groupsOf(address);
  const isIPv4 = groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff;

  if (isIPv4) {
    return groups.slice(6).flatMap((group) => [group >> 8, group & 0xff]).join('.');
  }

  const network = [...groups.slice(0, 4), 0, 0, 0, 0].map((group) => group.toString(16)).join(':');

  return shortIPv6(network);
}

// The eight numbers of an IPv6 address
function groupsOf(address) {
  const [head, tail = []] = shortIPv6(address).split('::').map((half) => half.split(':').filter(Boolean));
  const zeros = Array(8 - head.length - tail.length).fill('0');

  return [...head, ...zeros, ...tail].map((group) => parseInt(group, 16));
}

/**
 * Whose machine an address is, when it is one that passes requests of others on.
 * @param {string} address - An address.
 * @returns {'google'|'cloudflare'|null}
 */
function proxyOf(address) {
  if (!isAddress(address)) {
    return null;
  }

  const family = familyOf(address);

  if (GOOGLE.check(address, family)) {
    return 'google';
  }

  return CLOUDFLARE.check(address, family) ? 'cloudflare' : null;
}

module.exports = { isAddress, networkOf, proxyOf };
