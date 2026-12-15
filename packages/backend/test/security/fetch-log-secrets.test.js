/**
 * Test: no request options object ever combines `log: true` with a secret header.
 *
 * `wonderful-fetch` prints its WHOLE configuration, headers included, when a caller
 * passes `log: true`, so beside a credential header that flag writes the live credential
 * into Cloud Logging on every call.
 *
 * The scan reads source and does not care which function is called: ANY options object
 * pairing the two is a leak. Full-line comments are blanked first, keeping byte offsets
 * so reported line numbers stay true.
 */
const path = require('path');
const jetpack = require('fs-jetpack');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

const SOURCE_DIRS = [
  path.join(__dirname, '../../dist/omega'),
  path.join(__dirname, '../../dist/mcp'),
];

// `log: true` anywhere in an options object.
const LOG_FLAG = /\blog\s*:\s*true\b/g;

// A key that carries a credential: a credential header, an api key, or any dash or
// underscore `*-key` / `*-token` / `*-secret` key, since `log: true` dumps the body
// (`client_secret`) too. The trailing `:` keeps a VALUE (`'authorization_code'`)
// from matching, and the dash keeps `pageToken` out.
const SECRET_KEY = /['"]?(?:omega-admin-key|authorization|cookie|api[-_]?key|[a-z0-9]+(?:[-_][a-z0-9]+)*[-_](?:key|token|secret))['"]?\s*:/i;

/**
 * Blank every full-line comment, keeping the file's length and line count
 * identical so offsets and line numbers still line up with the real source.
 */
function blankComments(source) {
  let inBlock = false;

  return source.split('\n').map((line) => {
    const trimmed = line.trim();
    const opensBlock = trimmed.startsWith('/*');
    const isComment = inBlock || opensBlock || trimmed.startsWith('//') || trimmed.startsWith('*');

    if (opensBlock && !trimmed.includes('*/')) { inBlock = true; }
    if (inBlock && trimmed.includes('*/')) { inBlock = false; }

    return isComment ? ' '.repeat(line.length) : line;
  }).join('\n');
}

/**
 * The innermost object literal enclosing `index`, as a [start, end] span.
 * Walks back to the unmatched `{`, then forward to its partner.
 */
function enclosingObject(source, index) {
  let depth = 0;
  let start = -1;

  for (let i = index; i >= 0; i--) {
    if (source[i] === '}') { depth++; }
    if (source[i] === '{') {
      if (depth === 0) { start = i; break; }
      depth--;
    }
  }

  if (start === -1) { return null; }

  depth = 0;
  for (let i = start; i < source.length; i++) {
    if (source[i] === '{') { depth++; }
    if (source[i] === '}') {
      depth--;
      if (depth === 0) { return source.slice(start, i + 1); }
    }
  }

  return null;
}

describe('No options object logs a secret header', () => {
  test('no-log-true-alongside-a-secret-header', async () => {
    const offenders = [];

    for (const dir of SOURCE_DIRS) {
      for (const file of jetpack.find(dir, { matching: '*.js' })) {
        const source = blankComments(jetpack.read(file) || '');

        for (const match of source.matchAll(LOG_FLAG)) {
          const options = enclosingObject(source, match.index);
          const secret = options && SECRET_KEY.exec(options);

          if (!secret) { continue; }

          // The header NAME only, never the source line, which is where a
          // value would live.
          const line = source.slice(0, match.index).split('\n').length;
          offenders.push(`${path.relative(path.join(__dirname, '../..'), file)}:${line} (header "${secret[0].replace(/['":\s]/g, '')}")`);
        }
      }
    }

    if (offenders.length > 0) {
      assert.fail(`Options object logs a secret header: drop \`log: true\`: ${offenders.join(', ')}`);
    }
  });
});
