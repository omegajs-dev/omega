/**
 * Legacy-prefix guard: no shipped surface spells a legacy manager's prefix.
 *
 * The `omega` spellings have no `uj_*`, `site.uj.*`, `uj-*` or `__UJM_*` alias,
 * so a single `uj_icon` (copy-pasted from a legacy repo) renders nothing and
 * fails silently at build. This walks the SHIPPED surfaces (core, defaults,
 * themes, runtime, and dist, which carries the template kit web registers) and
 * fails on the first sighting. Prose may name the legacy managers: only the
 * prefixed identifiers below are banned.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/web/test');

const { WEB } = require('../lib/web-target.js');
const { COMPAT_REPLACEMENTS } = require('../../dist/vendor/template-kit/jekyll-compat.js');

// The legacy spellings, each with omega's own.
const RETIRED = [
  [/\buj_[a-z]/, 'omega_*'],
  [/\bsite\.uj\b/, 'site.omega'],
  [/\buj-(?:password|language|schema)-/, 'omega-*'],
  [/\bdata-uj-/, 'data-omega-*'],
  [/__UJM_/, '__OMEGA_*'],
  [/\b_ujLibrary\b/, 'omega._library'],
];

const SURFACES = ['core', 'defaults', 'runtime', 'dist', 'themes'];

// Each Jekyll filter name throws at render, naming its omega_* twin, so a shipped
// template calling one breaks every consumer build. A script's `||` is no filter call.
const JEKYLL_FILTERS = Object.keys(COMPAT_REPLACEMENTS);
const JEKYLL_FILTER_CALL = new RegExp(`(?<!\\|)\\|\\s*(${JEKYLL_FILTERS.join('|')})\\b`);
const TEMPLATE_SURFACES = ['core', 'defaults', 'themes', 'scaffold'];

// The ONE file that must spell the legacy names: `omega migrate`'s
// codemod reads them out of a legacy consumer and writes the omega spellings.
const EXEMPT = path.join(WEB, 'dist', 'migrate', 'rules.js');

// Vendored third-party trees carry their own vocabulary.
const SKIP_DIRS = new Set(['node_modules', 'dist', 'bootstrap']);
const SCAN_EXTENSIONS = new Set(['.js', '.mjs', '.cjs', '.json', '.json5', '.html', '.md', '.scss', '.css', '.txt', '.yml']);

function walk(dir) {
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      files.push(...walk(path.join(dir, entry.name)));
    } else if (SCAN_EXTENSIONS.has(path.extname(entry.name))) {
      files.push(path.join(dir, entry.name));
    }
  }
  return files;
}

describe('legacy-prefixes', () => {
  test('no legacy prefix sits on a shipped surface', () => {
    const sightings = [];

    for (const surface of SURFACES) {
      const dir = path.isAbsolute(surface) ? surface : path.join(WEB, surface);
      for (const file of walk(dir)) {
        if (file === EXEMPT) continue;
        const text = fs.readFileSync(file, 'utf8');
        for (const [pattern, replacement] of RETIRED) {
          if (!pattern.test(text)) continue;
          const line = text.split('\n').findIndex((each) => pattern.test(each)) + 1;
          sightings.push(`${path.relative(WEB, file)}:${line}: ${pattern} (use ${replacement})`);
        }
      }
    }

    assert.deepStrictEqual(sightings, [], `retired prefixes are back:\n${sightings.join('\n')}`);
  });

  test('no Jekyll filter name sits on a shipped template surface', () => {
    const sightings = [];

    for (const surface of TEMPLATE_SURFACES) {
      for (const file of walk(path.join(WEB, surface))) {
        fs.readFileSync(file, 'utf8').split('\n').forEach((line, index) => {
          const hit = line.match(JEKYLL_FILTER_CALL);
          if (hit) sightings.push(`${path.relative(WEB, file)}:${index + 1}: | ${hit[1]}`);
        });
      }
    }

    assert.deepStrictEqual(sightings, [], `retired Jekyll filters are back (use the omega_* name):\n${sightings.join('\n')}`);
  });
});
