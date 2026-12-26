/**
 * A built page's tags, the addresses in them, and its comments and scripts, read
 * one way by its six readers: the link check (link-resolver.js), the audit checks
 * (dist-audit.js), the base path (path-prefix.js), the pictures' cache mark
 * (cachebreak-html.js), the icons (inline-icons.js) and the minifier (minify-html.js).
 *
 * An attribute counts only where it stands in a tag. What a page SHOWS (code in
 * a sentence or in a `<pre>`), a comment and the text of a script are not markup,
 * and a tag written inside another tag's attribute is that attribute's value.
 */
const { readCodes } = require('@omega.js/devkit/read-codes');
const { mapSrcset } = require('./srcset.js');

// The rest of a tag up to its own `>`. A quote opens a value only right after a
// `=`, so a raw `>` in a value ends nothing and an apostrophe in a bare one
// (`title=don't`) opens nothing.
const TAG_REST = '[^>=]*(?:=\\s*(?:"[^"]*"|\'[^\']*\'|(?![\\s"\']))[^>=]*)*>';

// One step over a page: a comment, an element whose content is text (whole, group 1
// its opening tag and group 2 its name), or any other opening tag (group 3).
const TOKEN = new RegExp(
  `<!--[\\s\\S]*?-->|(<(script|style|textarea|title)(?=[\\s/>])${TAG_REST})[\\s\\S]*?</\\2(?=[\\s/>])[^>]*>|(<[a-z]${TAG_REST})`,
  'gi',
);

// EVERY attribute of a tag, in document order, not just the wanted ones: a scan
// that hunts `href=` alone reads an `href=` INSIDE another attribute's value (JSON
// in a data attribute) as a link. The quote that opened a value closes it.
const ATTRIBUTE = /(?<=[\s"'])([a-zA-Z_:][a-zA-Z0-9_:.-]*)(\s*=\s*)(?:"([^"]*)"|'([^']*)'|([^\s"'>][^\s>]*))/g;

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
 * Rewrite the opening tags of a page in place, and nothing else: what the page
 * shows, its comments and the text of its scripts stay as they are.
 * @param {string} html - a page
 * @param {function(string, string, number): string} mapTag - a tag whole, `<` to `>`, its name in
 *   lower case, such as `img`, and where in the page the tag ends → what to write in its place
 * @returns {string}
 */
function mapTags(html, mapTag) {
  return String(html).replace(TOKEN, (token, textTag, textElement, plainTag, start) => {
    const tag = textTag || plainTag;
    if (!tag) return token;

    // Every tag TOKEN finds starts with a `<` and a letter
    const element = tag.match(/^<([^\s/>]+)/)[1].toLowerCase();
    return `${mapTag(tag, element, start + tag.length)}${token.slice(tag.length)}`;
  });
}

/**
 * Rewrite the attributes of a page's tags in place, and nothing else, as mapTags does.
 * @param {string} html - a page
 * @param {function(string, string, string): string} mapValue - a name, its value as it stands in the page and the name of its tag, such as `img` → the value to write there
 * @returns {string}
 */
function mapAttributes(html, mapValue) {
  return mapTags(html, (tag, element) => tag.replace(ATTRIBUTE, (attribute, name, equals, double, single, bare) => {
    const quote = (double !== undefined && '"') || (single !== undefined && "'") || '';
    return `${name}${equals}${quote}${mapValue(name.toLowerCase(), double ?? single ?? bare, element)}${quote}`;
  }));
}

/**
 * Rewrite what a page holds as text and not as markup, in place: each comment, and
 * each script, style, textarea and title. All else of the page stays as it is.
 * @param {string} html - a page
 * @param {function(string, string, string): string} mapBlock - one of them whole, `<` to `>`, then its
 *   name in lower case and its opening tag, both undefined for a comment → what to write in its place
 * @returns {string}
 */
function mapTextBlocks(html, mapBlock) {
  return String(html).replace(TOKEN, (token, textTag, element, tag) => (
    tag ? token : mapBlock(token, element?.toLowerCase(), textTag)
  ));
}

module.exports = { tagsOf, attributesOf, mapTags, mapAttributes, mapTextBlocks, mapAddresses };
