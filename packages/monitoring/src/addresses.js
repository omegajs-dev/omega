/**
 * addresses: the cut every address gets in a recorded visit and in a timing. What follows a
 * `?` or a `#` can be a sign-in key, an email or what a person searched for, and neither
 * needs it.
 */

const { mapStrings } = require('@omega.js/config/map-strings');

// Where the SDK keeps what followed an address on its own. Some hold it with no `?` before it,
// where nothing in the text tells what it is
const TAILS = ['query_string', 'http.query', 'http.fragment', 'url.query', 'url.fragment'];

// A text that is one address, alone or after the method of a call. Its query can hold spaces
// where a page wrote it by hand, so all that follows the address goes
const ONE_ADDRESS = /^\s*(?:[A-Z]+ )?(?:[a-zA-Z][a-zA-Z\d+.-]*:)?\/[^\s?#]*(?=[?#])/;

// A text that is only what follows an address
const ONLY_TAIL = /^\s*[?#]/;

// A word of a sentence, or a value between quotes: the most an address in one can be
const WORD = /[^\s"'`<>]+/g;

/** One word, cut at its first `?` or `#` when it is an address: it has a slash before, or a query after. */
function cutWord(word) {
  const end = word.search(/[?#]/);
  const isAddress = end !== -1 && (word.slice(0, end).includes('/') || /^\?[^=]*=/.test(word.slice(end)));

  return isAddress ? word.slice(0, end) : word;
}

/**
 * A text with each address in it cut at its first `?` or `#`.
 *
 * @param {string} text - an address, a sentence that names some, or the tail of one alone
 * @returns {string} the text without what followed them
 */
function withoutQuery(text) {
  const [address] = ONE_ADDRESS.exec(text) || [];

  if (address !== undefined) {
    return address;
  }

  return ONLY_TAIL.test(text) ? '' : text.replace(WORD, cutWord);
}

/** What the SDK noted of one call or load, each address in it cut and each tail empty. */
function cutRecord(record) {
  const tails = TAILS.filter((name) => name in record).map((name) => [name, '']);

  return { ...mapStrings(record, withoutQuery), ...Object.fromEntries(tails) };
}

/**
 * One step of a trace: a span, or one of the last lines before it.
 *
 * @param {object} step - its own words, and what the SDK noted of it under `data`
 * @returns {object} a copy with no address's query in it
 */
function cutStep({ data, ...own }) {
  return { ...mapStrings(own, withoutQuery), ...(data && { data: cutRecord(data) }) };
}

/**
 * A trace as it may leave, from a page, an app or a backend: it names what it timed by whole
 * addresses, and a timing needs none of what follows them. An error report keeps it, but for
 * the sign-in values, since it can be what broke.
 *
 * @param {object} event - the SDK's event of a trace
 * @returns {object} a copy with no address's query in it
 */
function withoutQueries(event) {
  const { request, spans, breadcrumbs, contexts } = event;

  return {
    ...event,
    ...(request && { request: cutRecord(request) }),
    ...(spans && { spans: spans.map(cutStep) }),
    ...(breadcrumbs && { breadcrumbs: breadcrumbs.map(cutStep) }),
    ...(contexts?.trace && { contexts: { ...contexts, trace: cutStep(contexts.trace) } }),
  };
}

module.exports = { withoutQuery, cutStep, withoutQueries };
