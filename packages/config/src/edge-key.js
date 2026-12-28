/**
 * The edge key: what a brand's Cloudflare zone and its backend share. A rule of the zone sends
 * the key and the visitor's address with every request to `api.<domain>`, and the backend takes
 * that address when the key beside it is its own. The names of both headers, the one reading of
 * the key's `.env` line, and which brand gets a key: docs/manager/edge.md.
 *
 * Its own subpath, never part of the package's index: what bundles the index would carry
 * the public suffix list too (apex-domain.js).
 */

const { isDefaultPagesHost } = require('./api-address.js');
const { resolvedBrandHost } = require('./brand-host.js');
const { SERVICE_SWITCHES, all, hasTarget, realProject } = require('./env-when.js');

const EDGE_KEY = 'OMEGA_EDGE_KEY';
const EDGE_KEY_HEADER = 'omega-edge-key';
const VISITOR_HEADER = 'omega-visitor-ip';

// A backend of its own, behind a zone that omega sets up
const OWN_BACKEND = all(hasTarget('backend'), SERVICE_SWITCHES.edge, realProject());

/**
 * The values of the key's line: one, or two with a comma between them while it is changed.
 * The zone sends the first, the backend takes each.
 * @param {string} [line] - What `.env` holds under OMEGA_EDGE_KEY.
 * @returns {string[]} In the line's order, empty with no key.
 */
function edgeKeys(line) {
  return `${line || ''}`.split(',').map((key) => key.trim()).filter(Boolean);
}

/**
 * Whether the brand can have a key at all: a backend target, the edge service on, a real
 * project that is the brand's own, and an address that is no default one of GitHub Pages.
 * @param {object} config - The brand's config, or its backend's resolved view.
 * @returns {boolean}
 */
function canHaveEdgeKey(config) {
  const host = resolvedBrandHost({ brand: config.brand });

  return OWN_BACKEND(config) && config.cloud?.shared !== true && Boolean(host) && !isDefaultPagesHost(host);
}

/**
 * Whether the brand gets a key whatever its zone holds: one that can have it, on an apex
 * domain. On a subdomain the edge service looks at the API's DNS record first.
 * @param {object} config - The brand's config, or its backend's resolved view.
 * @returns {boolean}
 */
function wantsEdgeKey(config) {
  if (!canHaveEdgeKey(config)) return false;

  // Loaded at the call, since it brings the whole public suffix list
  const { getApexDomain } = require('./apex-domain.js');
  const host = resolvedBrandHost({ brand: config.brand });

  return getApexDomain(host) === host;
}

module.exports = { EDGE_KEY, EDGE_KEY_HEADER, VISITOR_HEADER, edgeKeys, canHaveEdgeKey, wantsEdgeKey };
