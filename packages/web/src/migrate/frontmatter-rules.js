/**
 * frontmatter-rules.js: the codemod rules that rewrite a legacy page's
 * frontmatter keys, each the `{ id, title, apply(text, ctx) }` shape of rules.js,
 * whose RULES table orders them. Frontmatter-scoped and TOP-LEVEL only: an
 * indented key belongs to some other block's data.
 */

const path = require('node:path');
const { isPlainObject } = require('@omega.js/config/merge');
const { CONFIG_SECTIONS } = require('../config-sections.js');
const { parseFrontmatter } = require('../customize.js');
const { pageTranslationError } = require('../translate/route-include.js');
const { toLines, fromLines } = require('./lines.js');

const NO_CHANGE = (text) => ({ text, edits: [], findings: [] });

/**
 * The line index that closes the frontmatter fence, or -1 when the file has none.
 * @param {string[]} lines
 * @returns {number}
 */
function fenceEndOf(lines) {
  return lines[0] === '---' ? lines.indexOf('---', 1) : -1;
}

/**
 * The index past a top-level key's indented body (blank lines end it).
 * @param {string[]} lines
 * @param {number} at - the key's own line
 * @param {number} limit - the fence's closing line
 * @returns {number}
 */
function blockEnd(lines, at, limit) {
  let end = at + 1;
  while (end < limit && /^\s+\S/.test(lines[end])) end++;
  return end;
}

/** A top-level key's inline value, any trailing YAML comment dropped. */
function inlineValue(line, key) {
  return line.slice(key.length + 1).replace(/\s+#.*$/, '').trim();
}

// `append: true` was the legacy add-below flag: the page body rendered BELOW
// the layout's default composition. A page body replaces it now, so the key
// renders the same as no key and is dropped here, with the finding that says so.
const appendFlag = {
  id: 'append-flag',
  title: 'the retired `append:` frontmatter flag → dropped',
  apply(text) {
    const { lines, trailingNewline } = toLines(text);
    const fenceEnd = fenceEndOf(lines);
    if (fenceEnd < 0) return NO_CHANGE(text);

    const at = lines.findIndex((line, index) => index > 0 && index < fenceEnd && /^append:/.test(line));
    if (at < 0) return NO_CHANGE(text); // already migrated: idempotent

    const out = [...lines];
    out.splice(at, 1);

    return {
      text: fromLines(out, trailingNewline),
      edits: [{ rule: 'append-flag', line: at + 1, before: lines[at].trim(), after: '' }],
      findings: [{
        check: 'append-flag', line: at + 1, severity: 'warning',
        message: '`append: true` is gone: a page body REPLACES the layout\'s default composition, and there is no '
          + 'flag to keep both. Run `omega customize <url>` to materialize the default bands into this page, then edit them '
          + 'with your own content below',
      }],
    };
  },
};

/**
 * The sitemap lines left once the `include: false` opt-out is gone, or null
 * when the block carries no such opt-out.
 * @param {string[]} lines
 * @param {number} at - the `sitemap:` line
 * @param {number} end - the index past its body
 * @returns {string[]|null}
 */
function sitemapRemainder(lines, at, end) {
  const value = inlineValue(lines[at], 'sitemap');
  if (value === 'false') return [];

  if (value.startsWith('{')) {
    const pairs = value.replace(/^\{|\}$/g, '').split(',').map((pair) => pair.trim()).filter(Boolean);
    const rest = pairs.filter((pair) => !/^include\s*:\s*false$/.test(pair));
    if (rest.length === pairs.length) return null;
    return rest.length ? [`sitemap: { ${rest.join(', ')} }`] : [];
  }

  if (value !== '') return null;
  const body = lines.slice(at + 1, end);
  const include = body.findIndex((line) => /^\s+include\s*:\s*false\s*(#.*)?$/.test(line));
  if (include < 0) return null;
  const rest = body.filter((line, index) => index !== include);
  return rest.some((line) => /^\s+[^\s#]/.test(line)) ? ['sitemap:', ...rest] : [];
}

/**
 * Write `index: false` into the frontmatter's `meta:` block, or open one at
 * `at`. Returns the new lines, or null when the page already decides `meta.index`.
 * @param {string[]} lines
 * @param {number} at - where a new `meta:` block goes
 * @param {number} fenceEnd
 * @returns {string[]|null}
 */
function withMetaIndexFalse(lines, at, fenceEnd) {
  const meta = lines.findIndex((line, index) => index > 0 && index < fenceEnd && /^meta:/.test(line));
  if (meta < 0) return [...lines.slice(0, at), 'meta:', '  index: false', ...lines.slice(at)];

  const value = inlineValue(lines[meta], 'meta');
  if (value.startsWith('{')) {
    if (/[{,]\s*index\s*:/.test(value)) return null;
    const inner = value.replace(/^\{|\}$/g, '').trim();
    const rewritten = `meta: { ${inner ? `${inner}, ` : ''}index: false }`;
    return [...lines.slice(0, meta), rewritten, ...lines.slice(meta + 1)];
  }

  const body = lines.slice(meta + 1, blockEnd(lines, meta, fenceEnd));
  if (body.some((line) => /^\s+index\s*:/.test(line))) return null;
  const indent = (body.find((line) => /^\s+[^\s#]/.test(line)) || '  ').match(/^\s+/)[0];
  return [...lines.slice(0, meta + 1), `${indent}index: false`, ...lines.slice(meta + 1)];
}

// A legacy page left the sitemap with `sitemap: false` or `sitemap.include:
// false`. That opt-out is `meta.index: false` now, one flag for every index;
// any other `sitemap` key stays for the build's meta-only warning to name.
const sitemapIndex = {
  id: 'sitemap-index',
  title: '`sitemap: false` / `sitemap.include: false` → `meta.index: false`',
  apply(text) {
    const { lines, trailingNewline } = toLines(text);
    const fenceEnd = fenceEndOf(lines);
    if (fenceEnd < 0) return NO_CHANGE(text);

    const at = lines.findIndex((line, index) => index > 0 && index < fenceEnd && /^sitemap:/.test(line));
    if (at < 0) return NO_CHANGE(text);

    const end = blockEnd(lines, at, fenceEnd);
    const remainder = sitemapRemainder(lines, at, end);
    if (remainder === null) return NO_CHANGE(text); // no opt-out left: already migrated, idempotent

    const stripped = [...lines.slice(0, at), ...remainder, ...lines.slice(end)];
    const out = withMetaIndexFalse(stripped, at + remainder.length, fenceEnd - (end - at) + remainder.length);
    const decided = out === null;

    return {
      text: fromLines(decided ? stripped : out, trailingNewline),
      edits: [{ rule: 'sitemap-index', line: at + 1, before: lines[at].trim(), after: decided ? '' : 'meta: index: false' }],
      findings: [{
        check: 'sitemap-index', line: at + 1, severity: 'warning',
        message: decided
          ? 'dropped the `sitemap` opt-out and kept this page\'s own `meta.index`: there is no "indexable but out of the '
            + 'sitemap" any more, so that flag now decides the robots tag, sitemap.xml, pages.json and llms.txt together. '
            + 'Set `meta.index: false` if the page should stay out'
          : 'the `sitemap` opt-out is `meta.index: false` now: the page is noindex AND out of sitemap.xml, pages.json and '
            + 'llms.txt, one flag for every index. Check the page was meant to leave search too',
      }],
    };
  },
};

/**
 * Split a head into its top-level blocks, each opened by an unindented `key:`. A comment above
 * a key belongs to that key: a block moved without it would leave the note over another one.
 * @param {string[]} lines
 * @param {number} fenceEnd
 * @returns {Array<{ key: string|null, line: number, keyLine: number, body: string[] }>} `line` is the block's
 *   first, a comment's included. `key` is null for lines that belong to none
 */
function headBlocks(lines, fenceEnd) {
  const blocks = [];
  let current = null;
  let lead = [];
  for (let i = 1; i < fenceEnd; i++) {
    const line = lines[i];
    const opener = line.match(/^([\w-]+):/);
    if (opener) {
      current = { key: opener[1], line: i + 1 - lead.length, keyLine: i + 1, body: [...lead, line] };
      lead = [];
      blocks.push(current);
      continue;
    }
    if (/^#/.test(line)) {
      lead.push(line); // a note waiting for the key it describes
      continue;
    }
    if (lead.length) { blocks.push({ key: null, body: lead }); lead = []; } // the key never came
    if (current && (line.trim() === '' || /^\s/.test(line))) {
      current.body.push(line);
      continue;
    }
    blocks.push({ key: null, body: [line] }); // a fence-level line of some other shape
    current = null;
  }
  if (lead.length) blocks.push({ key: null, body: lead });
  return blocks;
}

/** What the lines of a head say, `{}` when they do not parse. */
const headData = (lines) => parseFrontmatter(['---', ...lines, '---'].join('\n')).data;

/**
 * Whether a page's data under a name is its own answer to the site's `translation.include`: the
 * one config section the build takes bare, so it is right where it stands.
 * @param {string|null} key
 * @param {*} value
 * @returns {boolean}
 */
function isPageTranslation(key, value) {
  return key === 'translation' && pageTranslationError(value) === null;
}

/**
 * A head's lines with some of its blocks under the `config:` parent, at the indent that one has.
 * @param {object[]} blocks - headBlocks' answer
 * @param {object[]} moved - the ones that go there
 * @returns {string[]|null} null when the build would refuse that head: its `config:` holds one of
 *   them already, or one of the two is no plain block
 */
function underConfig(blocks, moved) {
  const config = blocks.find((block) => block.key === 'config');
  const indent = config?.body.find((line) => /^\s+[^\s#]/.test(line))?.match(/^\s+/)[0] ?? '  ';
  // Trailing blank lines belong BETWEEN blocks, not inside the moved one
  const indented = moved.flatMap(({ body }) => body.slice(0, body.findLastIndex((line) => line.trim() !== '') + 1))
    .map((line) => (line.trim() === '' ? line : `${indent}${line}`));
  const kept = blocks.filter((block) => !moved.includes(block))
    .flatMap((block) => (block === config ? [...block.body, ...indented] : block.body));
  const lines = config ? kept : [...kept, 'config:', ...indented];

  const held = headData(lines).config;
  return isPlainObject(held) && moved.every((block) => Object.hasOwn(held, block.key)) ? lines : null;
}

const PAGE_FILE = /^src[\\/]pages[\\/]/;

/**
 * The line for a config section's name that stays in a head as data of the page's own: where the
 * build refuses it, or where nothing reads it. None where it is fine as it is.
 * @param {{ key: string, keyLine: number }} block
 * @param {string} filePath
 * @param {function(string, string): boolean} isUnread
 * @returns {object[]} findings, one at most
 */
function keptBlock({ key, keyLine }, filePath, isUnread) {
  if (PAGE_FILE.test(filePath)) {
    return [{
      check: 'config-parent', line: keyLine, severity: 'error',
      message: `\`${key}\` stays, and the build takes no config section's name in a page's head: put it under \`config:\` `
        + `if the config was meant, else move it to \`${path.parse(filePath).name}.11tydata.json\` as this page's own data`,
    }];
  }
  if (!isUnread(filePath, key)) return [];
  return [{
    check: 'config-parent', line: keyLine, severity: 'warning',
    message: `\`${key}\` stays this document's own. Put it under \`config:\` if it was meant for the config`,
  }];
}

/** The line for a config section that cannot go under this head's `config:` as the two are written. */
const stuckBlock = ({ key, keyLine }) => ({
  check: 'config-parent', line: keyLine, severity: 'error',
  message: `\`${key}\` belongs under \`config:\`, and stays: this head's \`config:\` holds it already, or one of the two is not `
    + `written as an indented block. Put \`${key}\` under \`config:\` by hand`,
});

// A bare config section goes under a `config:` parent, since the build refuses it bare on a page.
// Page machinery (`meta:`, `schema:`) is no config and stays, and so does a name the pages set
// themselves. It re-indents whole blocks, so it runs with the inserting rules, after the others.
const configParent = {
  id: 'config-parent',
  title: 'bare config sections in frontmatter → under `config:`',
  apply(text, { filePath, ownerOf = () => 'config', isUnread = () => false } = {}) {
    const { lines, trailingNewline } = toLines(text);
    const fenceEnd = fenceEndOf(lines);
    if (fenceEnd < 0) return NO_CHANGE(text);

    const blocks = headBlocks(lines, fenceEnd);
    const sections = blocks.filter(({ key, body }) => CONFIG_SECTIONS.has(key) && !isPageTranslation(key, headData(body)[key]));
    const moved = [];
    const findings = [];
    for (const block of sections) {
      if (ownerOf(filePath, block.key) !== 'config') findings.push(...keptBlock(block, filePath, isUnread));
      else if (underConfig(blocks, [...moved, block])) moved.push(block);
      else findings.push(stuckBlock(block));
    }
    if (!moved.length) return { text, edits: [], findings }; // already migrated: idempotent

    return {
      text: fromLines([lines[0], ...underConfig(blocks, moved), ...lines.slice(fenceEnd)], trailingNewline),
      edits: moved.map((block) => ({
        rule: 'config-parent', line: block.line,
        before: `${block.key}:`, after: `config: ${block.key}:`,
      })),
      findings: [...findings, {
        check: 'config-parent', line: moved[0].line, severity: 'warning',
        message: `moved ${moved.map((block) => `\`${block.key}\``).join(', ')} under \`config:\`: a page overrides omega.json5 there now, `
          + 'and no config section keeps a bare spelling. Check the merged result renders what the page meant',
      }],
    };
  },
};

module.exports = { appendFlag, sitemapIndex, configParent, isPageTranslation };
