// Build-layer test for src/lib/_title-bar.js: the preload reads its window's title
// bar mode off the switch in its argv, and a page launched with no switch (a
// consumer's own view, a raw BrowserWindow) reads none and is left alone.

const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/desktop/test');
const { titleBarFrom } = require('../../../dist/lib/_title-bar.js');

describe('title-bar: the mode a page reads off its argv', () => {
  test('an argv with no title bar switch names no mode', () => {
    assert.strictEqual(titleBarFrom(['/path/to/electron', '--type=renderer', '--lang=en-US']), null);
  });

  test('an argv carrying --omega-title-bar=native names native', () => {
    assert.strictEqual(titleBarFrom(['/path/to/electron', '--type=renderer', '--omega-title-bar=native']), 'native');
  });
});
