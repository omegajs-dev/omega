/**
 * The apex (registrable) domain of a host, by the public suffix list, so a
 * suffix of two labels such as `co.uk` is read as one.
 *
 * Its own subpath, never part of the package's index: only a package that
 * loads it has to declare `psl`.
 */
const psl = require('psl');

/**
 * Get the apex (registrable) domain for any domain.
 * e.g. 'api.mybrand.com' → 'mybrand.com', 'sub.example.co.uk' → 'example.co.uk'
 *
 * @param {string} domain - Full domain (no protocol)
 * @returns {string} The apex domain, or `domain` as given when the list finds
 *   no registrable domain in it (`localhost`, `co.uk`, an empty text).
 */
function getApexDomain(domain) {
  const parsed = psl.parse(domain);
  return parsed.domain || domain;
}

module.exports = { getApexDomain };
