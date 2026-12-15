/**
 * The comments of a file of ours, read by the file's kind, and the runs of them
 * over the length limit, for the comment guard in `tracking-marks.test.js`.
 * The rule itself: CONTRIBUTING.md § Code comments.
 */
const path = require('node:path');
const { parseScript } = require('./convert-suites-ast.js');

const CAP = 4;
const HEADER_CAP = 8;
const DOC_CAP = 12;
const DIRECTIVE = /^\s*(?:#+|\/\/+|\/\*+|\*+)?\s*(?:shellcheck|eslint|prettier|TODO|FIXME)\b/;
// Copied in from someone else, or written by npm; then the docs, which link issues on purpose.
const NOT_OURS = /^packages\/web\/themes\/bootstrap\/(?:js|scss)\/|(?:^|\/)(?:LICENSE|package-lock\.json)$/;
const DOC = /(?:^|\/)(?:README|AGENTS|CHANGELOG|CONTRIBUTING|CLAUDE|SKILL)\.md$|^docs\/|^agent-plugins\/.*\.md$|^\.(?:claude|workkit)\//;
// An env file is read for traces but not for length: its runs are placeholders, not prose.
const ENV = /^\.env/;

const span = (start, length) => ({ start, end: start + length });

// A string, a `url()` or an address is skipped whole, so only what is left can open a comment.
const SLASH = /"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|url\([^)\n]*\)|[a-z]+:\/\/|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g;
function slashComments(text, base = 0) {
  return [...text.matchAll(SLASH)].filter(([m]) => /^\/[/*]/.test(m)).map((m) => span(base + m.index, m[0].length));
}

function scriptComments(text, file) {
  const found = [];
  const onComment = (block, value, start, end) => {
    if (!text.startsWith('#!', start)) found.push({ start, end });
  };
  try {
    parseScript(text, { onComment });
  } catch (error) {
    error.message = `${file}: ${error.message}`;
    throw error;
  }
  return found;
}

// A `#` opening a line, or one after a space outside quotes, comments to the line's end.
function hashComments(text, base = 0) {
  const found = [];
  let at = base;
  for (const line of text.split('\n')) {
    const bare = line.replace(/"(?:\\.|[^"\\])*"|'[^']*'/g, (s) => 'x'.repeat(s.length));
    const inline = /\s#(?=\s)/.exec(bare);
    const hit = /^\s*#/.test(line) ? line.indexOf('#') : inline ? inline.index + 1 : -1;
    if (hit >= 0 && !line.startsWith('#!')) found.push({ start: at + hit, end: at + line.length });
    at += line.length + 1;
  }
  return found;
}

function shellComments(text) {
  const found = [];
  let quote = '';
  let heredoc = null;
  let at = 0;
  for (const line of text.split('\n')) {
    if (heredoc) {
      if (line.trim() === heredoc) heredoc = null;
      at += line.length + 1;
      continue;
    }
    let comment = -1;
    for (let i = 0; i < line.length && comment < 0; i += 1) {
      const c = line[i];
      if (c === '\\' && quote !== "'") i += 1;
      else if (quote) quote = c === quote ? '' : quote;
      else if (c === '"' || c === "'") quote = c;
      else if (c === '#' && (i === 0 || /[\s;(]/.test(line[i - 1]))) comment = i;
    }
    const opens = !quote && !/<<</.test(line) && /<<-?\s*["']?(\w+)["']?/.exec(comment < 0 ? line : line.slice(0, comment));
    if (opens) [, heredoc] = opens;
    if (comment >= 0 && !(at === 0 && line.startsWith('#!'))) found.push({ start: at + comment, end: at + line.length });
    at += line.length + 1;
  }
  return found;
}

// An IE conditional is markup the production build keeps, so it is matched first and read as code.
const CONDITIONAL = /^<!--\[if/;
const MARKUP = /<!--\[if[\s\S]*?<!\[endif\]-->|<!--[\s\S]*?-->|\{%-?\s*comment\b[\s\S]*?endcomment\s*-?%\}|\{%-?\s*#[\s\S]*?%\}/g;
function pageComments(text) {
  const head = /^---\n[\s\S]*?\n---(?:\n|$)/.exec(text);
  const from = head ? head[0].length : 0;
  const body = text.slice(from);
  const marked = [...body.matchAll(MARKUP)].filter(([m]) => !CONDITIONAL.test(m)).map((m) => span(from + m.index, m[0].length));
  const inside = (index) => marked.some((c) => c.start <= index && index < c.end);
  const inline = [...body.matchAll(/<(script|style)\b([^>]*)>([\s\S]*?)<\/\1>/g)]
    .filter((m) => !/application\/(?:ld\+)?json|template/.test(m[2]))
    .map((m) => ({ at: from + m.index + m[0].indexOf('>') + 1, code: m[3] }))
    .filter(({ at }) => !inside(at))
    .flatMap(({ at, code }) => slashComments(code, at).filter((c) => !inside(c.start)));
  return [...(head ? hashComments(head[0]) : []), ...marked, ...inline].sort((a, b) => a.start - b.start);
}

function readerOf(file) {
  const base = path.basename(file);
  if (NOT_OURS.test(file) || DOC.test(file)) return null;
  if (/\.d\.[cm]?ts$|\.(?:s?css|json5|rules)$/.test(base)) return (text) => slashComments(text);
  if (/\.[cm]?js$|\.js\.txt$/.test(base) || /(?:^|\/)bin\/[^/.]+$/.test(file)) return scriptComments;
  if (/\.sh$/.test(base)) return shellComments;
  if (/\.ya?ml$|gitignore$|gitattributes$/.test(base) || ENV.test(base)) return (text) => hashComments(text);
  if (/\.(?:html|svg|plist|xml|md|md\.txt)$/.test(base)) return pageComments;
  return null;
}

/** Each comment of `text` as `{ start, end }`, read by the kind `file` names; none for a file never read, or no text. */
function commentsIn(file, text) {
  const read = readerOf(file);
  return read && !text.includes('\0') ? read(text, file) : [];
}

/** Each run of comment lines over its limit, as `line count`: 12 opening with a `/**` block, 8 as the file's header, 4 elsewhere. */
function longRuns(file, text) {
  if (ENV.test(path.basename(file))) return [];
  const lines = text.split('\n');
  const starts = [0];
  lines.forEach((line, n) => starts.push(starts[n] + line.length + 1));
  const lineOf = (index) => {
    let [lo, hi] = [0, lines.length - 1];
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= index) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  const rest = lines.map((line) => line.split(''));
  const touched = new Set();
  const opensDoc = new Set();
  for (const { start, end } of commentsIn(file, text)) {
    if (/^\/\*\*(?!\/)/.test(text.slice(start, end))) opensDoc.add(lineOf(start));
    for (let n = lineOf(start); n < lines.length && starts[n] < end; n += 1) {
      touched.add(n);
      for (let i = Math.max(0, start - starts[n]); i < Math.min(lines[n].length, end - starts[n]); i += 1) rest[n][i] = ' ';
    }
  }
  const found = [];
  const fence = /\.(?:html|md|md\.txt)$/.test(file) && lines[0] === '---';
  let run = null;
  let seen = false;
  const close = () => {
    if (run && run.count > run.cap) found.push(`${run.at + 1} ${run.count}`);
    seen = seen || Boolean(run);
    run = null;
  };
  lines.forEach((line, n) => {
    if (!touched.has(n) || rest[n].join('').trim() !== '') {
      close();
      seen = seen || (line.trim() !== '' && !line.startsWith('#!') && !(fence && n === 0));
      return;
    }
    if (DIRECTIVE.test(line)) return;
    run = run || { at: n, count: 0, cap: opensDoc.has(n) ? DOC_CAP : seen ? CAP : HEADER_CAP };
    run.count += 1;
  });
  close();
  return found;
}

module.exports = { commentsIn, longRuns, NOT_OURS };
