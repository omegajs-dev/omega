/**
 * Every template and defaults file is copied into a consumer's repo, whose own
 * guard may refuse an em dash (U+2014) at commit time. So neither tree carries one.
 *
 * Run (from packages/backend): npm test -- test/boot/defaults-em-dash.test.js
 */
const path = require('path');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { dashedFiles } = require('../../dist/vendor/devkit/test/dashed-files.js');

const TEMPLATES = path.join(__dirname, '..', '..', 'templates');
const DEFAULTS = path.join(__dirname, '..', '..', 'dist', 'defaults');

describe('The templates and defaults trees carry no em dash', () => {
  test('no-template-file-carries-an-em-dash', async () => {
    assert.deepStrictEqual(dashedFiles(TEMPLATES), []);
  });

  test('no-defaults-file-carries-an-em-dash', async () => {
    assert.deepStrictEqual(dashedFiles(DEFAULTS), []);
  });
});
