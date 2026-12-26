/**
 * Canonical top-level key order for brand omega.json5 files, applied on every
 * config writeback. Unknown keys keep their relative order after the known ones,
 * and nested layout stays exactly as authored.
 *
 * Loss-proof by construction: the root object is cut into contiguous TILES, one
 * per top-level entry, each from the end of the previous entry's last line to the
 * end of its own, so every comment and blank line belongs to exactly one tile.
 * Reordering permutes whole tiles and adds nothing but trailing commas. A result
 * that does not parse deep-equal to the input throws, and the caller writes nothing.
 */
const { isDeepStrictEqual } = require('node:util');
const JSON5 = require('json5');

const { parseRoot } = require('./edit.js');

// `targets` goes LAST: the per-target override layer reads best after every shared
// section it can override. Every SHARED_SCHEMA top-level key belongs here, and no
// key that is neither schema-known nor a named manager-owned block: the two drift
// guards in test/load/order.test.js fail on either.
const CANONICAL_TOP_LEVEL_ORDER = [
  'enabled', 'brand', 'url', 'type', 'company', 'socials', 'account', 'local', 'ports', 'node',
  'repo', 'domain',
  'edge', 'cloud', 'captcha', 'analytics',
  'monitoring', 'advertising', 'features', 'payment', 'auth', 'connections', 'sponsorships',
  'marketing', 'blog', 'devlog', 'reviews', 'seo', 'search',
  'dataRequest', 'forms', 'inbound',
  'server', 'assets', 'directory',
  'certificates', 'publishing', 'theme', 'ai', 'translation', 'client', 'migrations', 'targets',
];

/**
 * Reorder a brand omega.json5 source's top-level keys into canonical order,
 * comments riding with their keys. Returns the source unchanged when there
 * is nothing to reorder (or when the file's shape rules out safe tiling —
 * multiple entries on one line).
 *
 * @param {string} source - omega.json5 text (must parse).
 * @returns {string} Reordered source with identical data.
 */
function applyCanonicalOrder(source) {
  const original = JSON5.parse(source);

  // Every entry needs a trailing comma before tiles can be permuted — the
  // original last entry may lack one and would break mid-file. Insert from
  // the end so offsets stay valid, then re-parse.
  let text = source;
  const scan = parseRoot(text);
  if (scan.entries.length < 2) {
    return source;
  }
  const missingCommas = scan.entries
    .filter((entry) => !entry.hasComma)
    .sort((a, b) => b.valueNode.end - a.valueNode.end);
  for (const entry of missingCommas) {
    text = `${text.slice(0, entry.valueNode.end)},${text.slice(entry.valueNode.end)}`;
  }

  const root = parseRoot(text);

  // Prefix: everything through the end of the line the '{' sits on
  const firstNewline = text.indexOf('\n', root.start);
  if (firstNewline === -1) {
    return source; // single-line root — nothing to tile
  }
  const prefixEnd = firstNewline + 1;

  const lineEndAfter = (pos) => {
    const nl = text.indexOf('\n', pos);
    return nl === -1 ? pos : nl + 1;
  };

  const tiles = [];
  let cursor = prefixEnd;
  for (const entry of root.entries) {
    const end = lineEndAfter(entry.commaEnd);
    if (end <= cursor) {
      return source; // two entries share a line — tiling would tear it
    }
    tiles.push({ key: entry.key, text: text.slice(cursor, end) });
    cursor = end;
  }

  // Tail: anything between the last entry's line and the closing brace's
  // line (detached trailing comments) stays where it is
  const braceLineStart = text.lastIndexOf('\n', root.closeStart - 1) + 1;
  const tail = text.slice(cursor, Math.max(cursor, braceLineStart));

  const rank = (key) => {
    // `targets` is last by POLICY — even unknown keys (which rank after the
    // known ones, relative order kept) never sort past it.
    if (key === 'targets') {
      return Number.MAX_SAFE_INTEGER;
    }
    const index = CANONICAL_TOP_LEVEL_ORDER.indexOf(key);
    return index === -1 ? CANONICAL_TOP_LEVEL_ORDER.length : index;
  };
  const ordered = [...tiles].sort((a, b) => rank(a.key) - rank(b.key));

  if (ordered.every((tile, index) => tile === tiles[index]) && text === source) {
    return source; // already canonical, nothing inserted
  }

  const result = text.slice(0, prefixEnd)
    + ordered.map((tile) => tile.text).join('')
    + tail
    + text.slice(Math.max(cursor, braceLineStart));

  let parsed;
  try {
    parsed = JSON5.parse(result);
  } catch (e) {
    throw new Error(`Canonical reorder produced unparseable output — nothing written: ${e.message}`);
  }
  if (!isDeepStrictEqual(parsed, original)) {
    throw new Error('Canonical reorder changed the config data — nothing written');
  }

  return result;
}

module.exports = { applyCanonicalOrder, CANONICAL_TOP_LEVEL_ORDER };
