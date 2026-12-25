/**
 * The colors of a drawn mail, read where a person sees them: some words of it, and its
 * buttons. Each takes the mail parsed by cheerio, and answers its colors in lower case.
 * `_`-prefixed: a helper, never a suite.
 */
const assert = require('node:assert/strict');

/** The color an element's own style names. */
const named = (element, property = 'color') => element.css(property)?.toLowerCase();

/** The color the mail's style sheet gives a link, its last rule for one winning. */
function sheetLinkColor($) {
  const rules = $('style').text().split('}').map((rule) => rule.split('{').slice(-2));
  const forLinks = rules.filter(([selector]) => selector.split(',').some((part) => part.trim() === 'a'));

  return forLinks.map(([, style]) => named($('<a>').attr('style', style))).filter(Boolean).at(-1);
}

/**
 * The color some words are seen in: the nearest one named on or around them, a link's in the
 * style sheet when it names none. It throws unless they stand in one place.
 * @param {object} $ - The mail
 * @param {string} words - All that their element holds
 * @param {string} [among] - The elements they are looked for among, for words the mail holds twice
 * @returns {string|undefined} The color, undefined when none is named
 */
function colorOf($, words, among = '*') {
  const holds = (node) => $(node).text().trim() === words;
  const places = $(among).toArray().filter((node) => holds(node) && !$(node).children().toArray().some(holds));

  assert.strictEqual(places.length, 1, `"${words}" stands in one place of the mail, not ${places.length}`);

  return [places[0], ...$(places[0]).parents()]
    .map((node) => named($(node)) || ($(node).is('a') ? sheetLinkColor($) : undefined))
    .find(Boolean);
}

/**
 * The mail's buttons, its links that are filled.
 * @param {object} $ - The mail
 * @returns {Array<{ label: string, fill: string, ink: string }>} The words of each, its fill, and the color of the words
 */
function buttonsOf($) {
  return $('a').toArray().map((node) => $(node)).filter((link) => named(link, 'background'))
    .map((link) => ({ label: link.text().trim(), fill: named(link, 'background'), ink: named(link) }));
}

module.exports = { colorOf, buttonsOf };
