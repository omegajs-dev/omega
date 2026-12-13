// Build-layer pin for the background cache-warming flag: the background
// service worker's page cache is WRITE-ONLY (one caches.open, zero reads
// anywhere in the extension, and no context sends 'update-cache'): the same
// verdict as the web SW, so updateCache is disabled behind a single
// re-enable flag. background.js is a browser-context ES module
// (importScripts at top level), so this pins the SOURCE text rather than
// importing it.

const fs = require('fs');
const path = require('path');
const assert = require('node:assert/strict');
const { describe, test, steps } = require('@omega.js/extension/test');

const SOURCE = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'dist', 'background.js'), 'utf8');

describe('background.js cache warming: disabled behind CACHE_WARMING_ENABLED', () => {
  const step = steps();

  test('the flag is declared off at module scope', step(() => {
    assert.match(SOURCE, /const CACHE_WARMING_ENABLED = false;/);
  }));

  test('updateCache early-returns behind the flag (machinery stays wired)', step(() => {
    assert.match(SOURCE, /updateCache\(pages\) \{\s*if \(!CACHE_WARMING_ENABLED\) \{\s*return Promise\.resolve\(\);/);
    // The message command + the warm path survive for a one-flag re-enable
    assert.match(SOURCE, /command === 'update-cache'/);
    assert.match(SOURCE, /caches\.open\(this\.cache\.name\)/);
  }));

  test('the cache stays write-only: exactly one open call, zero reads', step(() => {
    // Call-form regexes: the flag comment mentions caches.open in prose
    assert.strictEqual((SOURCE.match(/caches\.open\(/g) || []).length, 1);
    assert.strictEqual(/caches\.match\(|cache\.match\(/.test(SOURCE), false);
  }));
});
