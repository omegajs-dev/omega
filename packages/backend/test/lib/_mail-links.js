/**
 * The links of a drawn mail, read as the mail app of whoever clicks one reads them.
 * `_`-prefixed: a helper, never a suite.
 */
const cheerio = require('cheerio');
const assert = require('node:assert/strict');

/** The address of the mail's one link whose text holds these words. It throws unless there is one. */
function hrefOf(html, words) {
  const $ = cheerio.load(html);
  const links = $('a').toArray().filter((node) => $(node).text().includes(words));

  assert.strictEqual(links.length, 1, `one link of the mail says "${words}", not ${links.length}`);

  return links[0].attribs.href;
}

/** The values an address carries, each under its name. One it carries more than once is the list of them. */
function valuesOf(address) {
  const { searchParams } = new URL(address);

  return Object.fromEntries([...searchParams.keys()].map((name) => {
    const all = searchParams.getAll(name);

    return [name, all.length === 1 ? all[0] : all];
  }));
}

/**
 * Where a link of the mail leads, and what it brings along.
 * @param {string} html - The mail
 * @param {string} words - Words of the link's text
 * @returns {{ address: string, values: object, utm: object }} The address without its values, and
 *   valuesOf() in two: `utm` the ones named `utm_`, `values` the rest
 */
function linkOf(html, words) {
  const href = hrefOf(html, words);
  const { origin, pathname } = new URL(href);
  const entries = Object.entries(valuesOf(href));
  const isUtm = ([name]) => name.startsWith('utm_');

  return {
    address: `${origin}${pathname}`,
    values: Object.fromEntries(entries.filter((entry) => !isUtm(entry))),
    utm: Object.fromEntries(entries.filter(isUtm)),
  };
}

module.exports = { hrefOf, valuesOf, linkOf };
