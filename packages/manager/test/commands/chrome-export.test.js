/**
 * `@omega.js/manager/chrome`: a brand's own script asks the manager which Chrome
 * to start, and gets the answer every omega program gets.
 *
 * Run: npm test -- test/commands/chrome-export.test.js
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { describe, test, writeTree } = require('@omega.js/devkit/test');

const { resolveChrome } = require('@omega.js/manager/chrome');

describe('the manager\'s Chrome export', () => {
  test('resolveChrome answers the file CHROME_PATH names', () => {
    const chrome = path.join(writeTree({ 'my-chrome': '' }, 'omega-chrome-export-'), 'my-chrome');

    assert.strictEqual(resolveChrome({ env: { CHROME_PATH: chrome } }), chrome);
  });
});
