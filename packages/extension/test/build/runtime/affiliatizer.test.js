// Build-layer tests for lib/affiliatizer.js: exercises the pure map data structure
// (the bulk of its high-value, currently-untested code). `Affiliatizer.initialize()`
// touches `window.location` / `chrome.storage` and requires a browser context, so it is
// not testable at this layer. The regex map IS testable: deterministic, no IO, no globals.

const path = require('path');

const Affiliatizer = require(path.join(__dirname, '..', '..', '..', 'dist', 'lib', 'affiliatizer.js'));
const assert = require('node:assert/strict');
const { describe, test, steps } = require('@omega.js/extension/test');

describe('lib/affiliatizer: URL-match map', () => {
  const step = steps();

  test('get() returns an array of entries', step(() => {
    const map = Affiliatizer.get();
    assert.strictEqual(Array.isArray(map), true);
    assert.ok(map.length > (0));
  }));

  test('every entry has { id, match, replace }', step(() => {
    for (const entry of Affiliatizer.get()) {
      assert.strictEqual(typeof entry.id, 'string');
      assert.ok(entry.match instanceof RegExp);
      assert.strictEqual(typeof entry.replace, 'object');
    }
  }));

  test('entry ids are unique', step(() => {
    const ids = Affiliatizer.get().map((e) => e.id);
    const set = new Set(ids);
    assert.strictEqual(set.size, ids.length);
  }));

  test('amazon regex matches amazon.com hostnames', step(() => {
    const amazon = Affiliatizer.get().find((e) => e.id === 'amazon');
    assert.notStrictEqual(amazon, undefined);
    assert.strictEqual(amazon.match.test('www.amazon.com'), true);
    assert.strictEqual(amazon.match.test('smile.amazon.com'), true);
    assert.strictEqual(amazon.match.test('example.com'), false);
  }));

  test('every entry that has replace.href has a valid URL', step(() => {
    for (const entry of Affiliatizer.get()) {
      if (!entry.replace.href) continue;
      let threw = false;
      try { new URL(entry.replace.href); } catch (_) { threw = true; }
      assert.strictEqual(threw, false);
    }
  }));
});
