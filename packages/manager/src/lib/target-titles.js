/**
 * What a brand and each of its targets are called in an outside service, for a person to
 * read: the one home of the words, so Google Analytics and Sentry name the same thing alike.
 */

// Target TYPE → its words. Any other type goes by the target's own name
const TARGET_WORDS = {
  web: 'Website',
  backend: 'Backend',
  desktop: 'Desktop App',
  extension: 'Browser Extension',
  mobile: 'Mobile App',
};

/**
 * A brand's title.
 *
 * @param {{ name: string, url?: string }} brand - The config's `brand` section
 * @returns {string} `OddMono (oddmono.co)`, the name alone for a brand with no address
 */
function brandTitle({ name, url }) {
  return url ? `${name} (${url.replace(/^https?:\/\//, '').replace(/\/$/, '')})` : name;
}

/**
 * One target's title.
 *
 * @param {{ name: string }} brand - The config's `brand` section
 * @param {{ name: string, type: string }} target - An entry of targetEntries()
 * @returns {string} `OddMono - Website`
 */
function targetTitle(brand, { name, type }) {
  return `${brand.name} - ${TARGET_WORDS[type] || name}`;
}

module.exports = { brandTitle, targetTitle };
