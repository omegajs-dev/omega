// The renderer frame is sent into the harness page as text, so a case reaches only
// what the frame hands it and the page's globals, never a name of this file.

const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');

const FILE_NAME = 'declared by the file';

describe('renderer frame scope', () => {
  inApp('renderer', ({ test }) => {
    test('a name the file declares outside fn is unreachable in the page', () => typeof FILE_NAME, (value) => {
      assert.equal(value, 'undefined');
    });
  });
});
