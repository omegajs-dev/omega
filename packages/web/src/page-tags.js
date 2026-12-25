/**
 * A built page's tags and the addresses in them, read one way by its three
 * readers: the link check (link-resolver.js), the audit checks (dist-audit.js)
 * and the base path (path-prefix.js).
 *
 * An attribute counts only where it stands in a tag. What a page SHOWS (code in
 * a sentence or in a `<pre>`), a comment and the text of a script are not markup,
 * and a tag written inside another tag's attribute is that attribute's value.
 */
const markdownIt = require('markdown-it');
const { mapSrcset } = require('./srcset.js');

// The rest of a tag up to its own `>`. A quote opens a value only right after a
// `=`, so a raw `>` in a value ends nothing and an apostrophe in a bare one
// (`title=don't`) opens nothing.
const TAG_REST = '[^>=]*(?:=\\s*(?:"[^"]*"|\'[^\']*\'|(?![\\s"\']))[^>=]*)*>';

// One step over a page: a comment, an element whose content is text (group 1 its
// opening tag), or any other opening tag (group 3).
const TOKEN = new RegExp(
  `<!--[\\s\\S]*?-->|(<(script|style|textarea|title)(?=[\\s/>])${TAG_REST})[\\s\\S]*?</\\2|(<[a-z]${TAG_REST})`,
  'gi',
);

// EVERY attribute of a tag, in document order, not just the wanted ones: a scan
// that hunts `href=` alone reads an `href=` INSIDE another attribute's value (JSON
// in a data attribute) as a link. The quote that opened a value closes it.
const ATTRIBUTE = /(?<=[\s"'])([a-zA-Z_:][a-zA-Z0-9_:.-]*)(\s*=\s*)(?:"([^"]*)"|'([^']*)'|([^\s"'>][^\s>]*))/g;

// A character a page writes as a code, such as `&amp;`. The kit's markdown reads
// the whole table of them.
const CHARACTER_CODE = /&(?:[a-z][a-z\d]*|#\d+|#x[\da-f]+);/gi;
const { unescapeAll } = markdownIt().utils;

const mapOne = (value, mapUrl) => mapUrl(value);

// The kinds of `data-lazy` that hold an address, each with how it is mapped. They
// are branches of the late loader's `switch` (core/js/core/lazy-loading.js): one
// it gains there that holds an address joins these.
const LATE_KINDS = new Map([
  ['@src', mapOne],
  ['@srcset', mapSrcset],
  ['@bg', mapOne],
]);

// The attributes that hold a site address, each with how it is mapped
const ADDRESS_ATTRIBUTES = new Map([
  ['href', mapOne],
  ['src', mapOne],
  ['poster', mapOne],
  ['srcset', mapSrcset],
  ['data-lazy', mapLate],
]);

/** Map the addresses of a `data-lazy` value, `<kind> <what it loads>`. */
function mapLate(value, mapUrl) {
  const [kind, ...rest] = value.split(' ');
  const map = LATE_KINDS.get(kind);
  return map ? `${kind} ${map(rest.join(' ').trim(), mapUrl)}` : value;
}

/**
 * Map each address one attribute of a page holds.
 * @param {string} name - the attribute's name: the whole name, so `data-src` is not `src`
 * @param {string} value - its value
 * @param {function(string): string} mapUrl - an address → the one to write in its place
 * @returns {string} the value as it came for an attribute that holds none
 */
function mapAddresses(name, value, mapUrl) {
  const map = ADDRESS_ATTRIBUTES.get(name.toLowerCase());
  return map ? map(value, mapUrl) : value;
}

/**
 * The opening tags of a page, in document order, each whole (`<` to `>`).
 * @param {string} html - a page
 * @returns {string[]}
 */
function tagsOf(html) {
  const tags = [];
  for (const [, textTag, , tag] of String(html).matchAll(TOKEN)) {
    if (textTag || tag) tags.push(textTag || tag);
  }
  return tags;
}

/** A value as a browser reads it: `&amp;` is `&`. */
const readCodes = (value) => (value.includes('&') ? value.replace(CHARACTER_CODE, (code) => unescapeAll(code)) : value);

/**
 * Every attribute of these tags that carries a value.
 * @param {string} tags - one tag, or several joined
 * @returns {Array<[string, string]>} its name in lower case and its value as a browser reads it
 */
function attributesOf(tags) {
  const attributes = [];
  for (const [, name, , double, single, bare] of tags.matchAll(ATTRIBUTE)) {
    attributes.push([name.toLowerCase(), readCodes(double ?? single ?? bare)]);
  }
  return attributes;
}

/**
 * Rewrite the attributes of a page's tags in place, and nothing else: what the
 * page shows, its comments and the text of its scripts stay as they are.
 * @param {string} html - a page
 * @param {function(string, string): string} mapValue - a name and its value as it stands in the page → the value to write there
 * @returns {string}
 */
function mapAttributes(html, mapValue) {
  const mapTag = (tag) => tag.replace(ATTRIBUTE, (attribute, name, equals, double, single, bare) => {
    const quote = (double !== undefined && '"') || (single !== undefined && "'") || '';
    return `${name}${equals}${quote}${mapValue(name.toLowerCase(), double ?? single ?? bare)}${quote}`;
  });

  return String(html).replace(TOKEN, (token, textTag, element, tag) => {
    if (tag) return mapTag(tag);
    return textTag ? `${mapTag(textTag)}${token.slice(textTag.length)}` : token;
  });
}

module.exports = { tagsOf, attributesOf, mapAttributes, mapAddresses };
