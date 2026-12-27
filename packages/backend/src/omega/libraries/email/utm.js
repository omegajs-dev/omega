/**
 * The `utm_` values of every mail's links: what they are (mailUtm), and the one pass that puts
 * them on the links of a finished mail (tagLinks) or of a newsletter's markdown copy
 * (tagMarkdownLinks). The config, the names and the order that wins:
 * docs/backend/email-system.md § UTM Auto-Tagging.
 */
const MarkdownIt = require('markdown-it');
const { schemaDefaults } = require('@omega.js/config');
const { deepMerge } = require('@omega.js/config/merge');
const { readCodes } = require('@omega.js/devkit/read-codes');
const { escapeHtml } = require('./constants.js');
const { resolveTemplateVars } = require('./template-vars.js');

// What `{mail.type}` gives for each kind of mail
const MAIL_TYPES = { transactional: 'transactional', campaigns: 'marketing', newsletter: 'newsletter' };

const UTM_DEFAULTS = schemaDefaults().marketing.utm;

// A mark the mail service fills in as it sends, SendGrid's `<%...%>` or Beehiiv's `{{...}}`: an
// address with one is not finished, so it is left as it is
const SERVICE_MARK = /<%|\{\{/;

// An <a> up to its address. The address is in quotes, only the one that opened it closing it, or
// bare, as a page somebody else wrote may have it.
const HTML_LINK = /<a(\s(?:[^>]*?\s)??)href\s*=\s*(?:(["'])([\s\S]*?)\2|([^\s"'>]+))/gi;

// What the markdown pass stops at. An escaped character and code: nothing in them is a link.
// `before`: an address follows, in `[text](address)` or `[name]: address`. `alone`: an address
// standing by itself. `opens` and `closes`: the brackets of a link's or a picture's text.
const MARKDOWN_MARK = /\\[\s\S]|(`+)[\s\S]*?\1|(?<before>\]\(\s*|^ {0,3}\[[^\]\n]+\]:[ \t]*)|(?<alone><https?:\/\/[^\s<>]+>|https?:\/\/)|(?<opens>!?\[)|(?<closes>\])/gim;

// The rest of `[text](address "title")` after its address
const MARKDOWN_LINK_END = /\s*(?:"[^"]*"|'[^']*'|\([^()]*\))?\s*\)/y;

const { helpers: { parseLinkDestination }, linkify } = new MarkdownIt();

/**
 * The `utm_` values a mail's links get: omega's defaults, under the config for all mails, under
 * the config for this kind, under the mail's own.
 *
 * @param {object} config - omega.config
 * @param {object} mail
 * @param {string} mail.kind - `transactional`, `campaigns` or `newsletter`
 * @param {string} mail.name - What `{mail.name}` gives
 * @param {object|false} [mail.utm] - The campaign's or the call's own, `false` for none at all
 * @returns {object} `{ utm_source: 'acme', ... }`, and `{}` when they are off
 */
function mailUtm(config, { kind, name, utm }) {
  const { marketing, brand } = config;
  const { enabled, ...values } = deepMerge(...[UTM_DEFAULTS, marketing?.utm, marketing?.[kind]?.utm, utm].map(layerOf));

  if (!enabled) {
    return {};
  }

  const filled = resolveTemplateVars(values, brand, { mail: { name: name || '', type: MAIL_TYPES[kind] } });

  return Object.fromEntries(Object.entries(filled)
    .map(([key, value]) => [key, cleanValue(value)])
    .filter(([, value]) => value));
}

// One place's `utm` section as a layer. `false` is short for `enabled: false`, and a `null`, the
// section's or its switch's, says nothing, so the place below answers.
function layerOf(section) {
  const { enabled, ...values } = section === false ? { enabled: false } : section || {};

  return { ...values, enabled: enabled ?? undefined };
}

// A value as a link carries it: small letters, digits and underscores. '' for none.
function cleanValue(value) {
  return String(value ?? '')
    .toLowerCase()
    .replace(/['`]/g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '');
}

/**
 * Put the values on each http and https link of a mail, whoever's site it leads to. A value a
 * link has already stays, and a link that lacks none is not touched.
 *
 * @param {string} html - The finished mail
 * @param {object} [values] - mailUtm()'s answer
 * @returns {string}
 */
function tagLinks(html, values = {}) {
  if (!html || !Object.keys(values).length) {
    return html;
  }

  // An address is read and written in HTML's codes
  return html.replace(HTML_LINK, (match, before, quote, quoted, bare) => {
    const tagged = tagAddress(readCodes(quoted ?? bare), values);

    return tagged ? `<a${before}href="${escapeHtml(tagged)}"` : match;
  });
}

/**
 * tagLinks() for markdown. A picture's address is no link and stays. An address standing by
 * itself becomes a link that shows it as it was.
 *
 * @param {string} markdown
 * @param {object} [values] - mailUtm()'s answer
 * @returns {string}
 */
function tagMarkdownLinks(markdown, values = {}) {
  if (!markdown || !Object.keys(values).length) {
    return markdown;
  }

  const marks = new RegExp(MARKDOWN_MARK);
  // The brackets still open, innermost last: `true` for a link's, `false` for a picture's
  const open = [];
  let tagged = '';
  let copied = 0;

  const replace = (start, end, text) => {
    tagged += markdown.slice(copied, start) + text;
    copied = end;
  };

  for (let match = marks.exec(markdown); match; match = marks.exec(markdown)) {
    const { before, alone, opens, closes } = match.groups;

    if (opens) {
      open.push(opens === '[');
    } else if (closes) {
      open.pop();
    } else if (before) {
      const start = marks.lastIndex;
      const isLink = before.startsWith(']') ? open.pop() : true;
      const { ok, pos, str } = parseLinkDestination(markdown, start, markdown.length);
      const end = before.startsWith(']') ? endOfLink(markdown, pos) : pos;

      // No address, or nothing closes it: plain text, read on inside it
      if (!ok || end === null) {
        continue;
      }

      const address = isLink && tagAddress(str, values);
      const written = markdown.slice(start, pos);

      if (address) {
        // Angle brackets hold an address whose own brackets could end it
        replace(start, pos, written.startsWith('<') || written.includes('\\') ? `<${address}>` : address);
      }

      marks.lastIndex = end;
    } else if (alone && !open.length) {
      const text = alone.startsWith('<') ? alone.slice(1, -1) : addressAt(markdown, match.index);
      const address = text && tagAddress(text, values);

      if (address) {
        const end = match.index + (alone.startsWith('<') ? alone.length : text.length);

        replace(match.index, end, `[${text}](${address})`);
        marks.lastIndex = end;
      }
    }
  }

  return tagged + markdown.slice(copied);
}

// The address standing by itself at `from`. One with a SERVICE_MARK is its whole word, since
// linkify would end it at the mark.
function addressAt(markdown, from) {
  const text = markdown.slice(from);
  const [word] = text.match(/^\S+/);

  return SERVICE_MARK.test(word) ? word : linkify.matchAtStart(text)?.raw;
}

// Where `[text](address "title")` ends, read from the end of its address. Null when nothing closes it.
function endOfLink(markdown, from) {
  const end = new RegExp(MARKDOWN_LINK_END);
  end.lastIndex = from;

  return end.test(markdown) ? end.lastIndex : null;
}

/**
 * One address with the values it lacks.
 *
 * @param {string} address
 * @param {object} values - mailUtm()'s answer
 * @returns {string|null} Null when it takes none: it has them all, it is no http or https address,
 *   or it holds a SERVICE_MARK
 */
function tagAddress(address, values) {
  const url = SERVICE_MARK.test(address) ? null : URL.parse(address);

  if (!url || !['http:', 'https:'].includes(url.protocol)) {
    return null;
  }

  const missing = Object.entries(values).filter(([key]) => !url.searchParams.has(key));

  if (!missing.length) {
    return null;
  }

  missing.forEach(([key, value]) => url.searchParams.set(key, value));

  return url.toString();
}

module.exports = { mailUtm, tagLinks, tagMarkdownLinks };
