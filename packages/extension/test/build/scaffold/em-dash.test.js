// Every defaults file is copied into a consumer's repo, whose own guard may
// refuse an em dash (U+2014) at commit time. So no defaults file carries one.

const path = require('path');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/extension/test');
const { dashedFiles } = require('../../../dist/vendor/devkit/test/dashed-files.js');

const DEFAULTS = path.join(__dirname, '..', '..', '..', 'dist', 'defaults');

describe('defaults tree carries no em dash', () => {
  test('no defaults file carries an em dash', () => {
    assert.deepStrictEqual(dashedFiles(DEFAULTS), []);
  });
});
