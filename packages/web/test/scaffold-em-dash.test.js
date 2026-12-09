/**
 * Every scaffold file is copied into a consumer's repo, whose own guard may
 * refuse an em dash (U+2014) at commit time. So no scaffold file carries one.
 */
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/web/test');
const { dashedFiles } = require('@omega.js/devkit/test/dashed-files');
const { WEB } = require('./lib/web-target.js');

const SCAFFOLD = path.join(WEB, 'scaffold');

describe('scaffold-em-dash', () => {
  test('no scaffold file carries an em dash', () => {
    assert.deepStrictEqual(dashedFiles(SCAFFOLD), []);
  });
});
