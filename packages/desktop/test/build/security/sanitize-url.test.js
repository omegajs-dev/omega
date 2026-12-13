// sanitize-url tests: zero-trust URL gate for shell.openExternal and friends.

const sanitizeURL = require('../../../dist/utils/sanitize-url.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/desktop/test');

describe('sanitize-url', () => {
  test('passes http:// URLs through unchanged', () => {
    assert.strictEqual(sanitizeURL('http://example.com'), 'http://example.com');
    assert.strictEqual(sanitizeURL('http://example.com/path?q=1#x'), 'http://example.com/path?q=1#x');
  });

  test('passes https:// URLs through unchanged', () => {
    assert.strictEqual(sanitizeURL('https://example.com'), 'https://example.com');
    assert.strictEqual(sanitizeURL('https://localhost:4000/dashboard'), 'https://localhost:4000/dashboard');
  });

  test('blocks javascript: protocol', () => {
    assert.strictEqual(sanitizeURL('javascript:alert(1)'), '');
    assert.strictEqual(sanitizeURL('JAVASCRIPT:alert(1)'), '');
    assert.strictEqual(sanitizeURL('  javascript:alert(1)'), '');
  });

  test('blocks data: protocol', () => {
    assert.strictEqual(sanitizeURL('data:text/html,<script>alert(1)</script>'), '');
  });

  test('blocks file: protocol', () => {
    assert.strictEqual(sanitizeURL('file:///etc/passwd'), '');
  });

  test('blocks vbscript: protocol', () => {
    assert.strictEqual(sanitizeURL('vbscript:msgbox(1)'), '');
  });

  test('blocks custom schemes (mailto, restart-manager, chrome)', () => {
    assert.strictEqual(sanitizeURL('mailto:foo@bar.com'), '');
    assert.strictEqual(sanitizeURL('restart-manager://message?command=register'), '');
    assert.strictEqual(sanitizeURL('chrome://settings'), '');
  });

  test('returns empty for non-string inputs', () => {
    assert.strictEqual(sanitizeURL(null), '');
    assert.strictEqual(sanitizeURL(undefined), '');
    assert.strictEqual(sanitizeURL(''), '');
    assert.strictEqual(sanitizeURL(123), '');
    assert.strictEqual(sanitizeURL({}), '');
    assert.strictEqual(sanitizeURL([]), '');
  });

  test('returns empty for malformed URLs', () => {
    assert.strictEqual(sanitizeURL('not a url'), '');
    assert.strictEqual(sanitizeURL('://no-protocol'), '');
  });
});
