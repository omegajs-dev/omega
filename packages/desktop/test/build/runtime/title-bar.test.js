// Build-layer test for src/lib/_title-bar.js: the preload reads its window's title
// bar mode off the switch in its argv, and a page launched with no switch (a
// consumer's own view, a raw BrowserWindow) reads none and is left alone. And the
// Windows overlay a window config resolves to, its defaults filling what it leaves out.

const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/desktop/test');
const { titleBarFrom, windowsOverlay } = require('../../../dist/lib/_title-bar.js');

describe('title-bar: the Windows overlay of a window config', () => {
  test('a config naming one overlay key keeps the defaults beside it', () => {
    assert.deepStrictEqual(windowsOverlay({ titleBarOverlay: { color: '#111111' } }), { color: '#111111', symbolColor: '#000000', height: 36 });
  });

  test('an overlay unset, null or off is the defaults, its color the window\'s own background', () => {
    const defaults = { color: '#222222', symbolColor: '#000000', height: 36 };

    for (const overlay of [{}, { titleBarOverlay: null }, { titleBarOverlay: false }]) {
      assert.deepStrictEqual(windowsOverlay({ backgroundColor: '#222222', ...overlay }), defaults);
    }
    assert.strictEqual(windowsOverlay({}).color, '#ffffff');
  });
});

describe('title-bar: the mode a page reads off its argv', () => {
  test('an argv with no title bar switch names no mode', () => {
    assert.strictEqual(titleBarFrom(['/path/to/electron', '--type=renderer', '--lang=en-US']), null);
  });

  test('an argv carrying --omega-title-bar=native names native', () => {
    assert.strictEqual(titleBarFrom(['/path/to/electron', '--type=renderer', '--omega-title-bar=native']), 'native');
  });
});
