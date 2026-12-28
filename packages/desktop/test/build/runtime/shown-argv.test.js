// Build-layer tests for src/utils/shown-argv.js: the arguments of a launch as a log line shows
// them, with the value of each flag the app named in `startup.privateFlags` hidden. A second
// launch's two lists are main/links/deep-link.test.js's, and the built app's own lines are
// boot/launch/private-flags.test.js's.

const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/desktop/test');
const { shownArgv } = require('../../../dist/utils/shown-argv.js');

// An app that named the one flag
const PAIRED = { startup: { privateFlags: ['--pair'] } };

describe('shown-argv: a launch\'s arguments as a log line shows them', () => {
  test('the argument behind a private flag is hidden, and every other one is shown', () => {
    assert.strictEqual(shownArgv(['--pair', 'CODE', '--title', 'Hi'], PAIRED), '["--pair","***","--title","Hi"]');
  });

  test('what stands behind the = of a private flag is hidden', () => {
    assert.strictEqual(shownArgv(['--pair=CODE'], PAIRED), '["--pair=***"]');
  });

  test('a private flag with no value, ahead of another flag or last, hides nothing', () => {
    assert.strictEqual(shownArgv(['--pair', '--title', 'Hi'], PAIRED), '["--pair","--title","Hi"]');
    assert.strictEqual(shownArgv(['--title', 'Hi', '--pair'], PAIRED), '["--title","Hi","--pair"]');
  });

  test('the value of a flag that only starts like a private one is shown', () => {
    assert.strictEqual(shownArgv(['--pairs', 'CODE', '--pairs=CODE'], PAIRED), '["--pairs","CODE","--pairs=CODE"]');
  });

  // On Windows a second launch's flags come in small letters, while its start line has them as typed.
  test('a private flag with a capital is hidden in small letters too, with the start line it was typed on or without', () => {
    for (const from of [undefined, ['--pairCode=CODE']]) {
      assert.strictEqual(shownArgv(['--paircode=CODE'], { startup: { privateFlags: ['--pairCode'] } }, from), '["--paircode=***"]', JSON.stringify(from));
    }
  });

  test('an app that names no private flag has every argument shown, a link up to its ?', () => {
    for (const config of [{}, { startup: { mode: 'normal' } }, { startup: false }]) {
      assert.strictEqual(shownArgv(['--pair', 'CODE', 'myapp://user/9?token=abc'], config), '["--pair","CODE","myapp://user/9"]', JSON.stringify(config));
    }
  });
});
