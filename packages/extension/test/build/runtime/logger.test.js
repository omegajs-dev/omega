// Build-layer test for lib/logger-lite: the extension's binding of the one
// runtime logger factory, whose own suite in config holds the tag and the methods.

const assert = require('node:assert/strict');
const { describe, test, captureConsole } = require('@omega.js/extension/test');

const { createLogger } = require('@omega.js/extension/lib/logger-lite');

describe('lib/logger-lite: the extension\'s own tag', () => {
  test('a line opens with [@omega.js/extension:<module>], then the arguments', (t) => {
    const { log } = captureConsole(t, ['log'], { raw: true });
    createLogger('feature-x').log('hello', 'world');

    assert.deepStrictEqual(log, [['[@omega.js/extension:feature-x]', 'hello', 'world']]);
  });
});
