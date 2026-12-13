// format-fetch-error tests: one-line, truncated, humanized fetch-failure messages.
// Guards against the "wonderful-fetch puts an entire HTML 404 page in e.message"
// log-spam case (remote-config / remote-scripts brand-site fetches).

const formatFetchError = require('../../../dist/utils/format-fetch-error.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/desktop/test');

describe('format-fetch-error', () => {
  test('passes short plain messages through unchanged', () => {
    assert.strictEqual(formatFetchError(new Error('Request timed out')), 'Request timed out');
    assert.strictEqual(formatFetchError(new Error('Response is not JSON: SyntaxError: Unexpected token <')), 'Response is not JSON: SyntaxError: Unexpected token <');
  });

  test('replaces an HTML error-page body with a short description', () => {
    const e = new Error('<!doctype html><html aria-busy="true" data-loader="default"><head><title>404</title></head><body>Page not found</body></html>');
    e.status = 404;
    const out = formatFetchError(e);
    assert.strictEqual(out, 'HTTP 404: response was an HTML page, not the expected resource');
    assert.ok(!out.includes('<'), `expected ${JSON.stringify(out)} not to include ${JSON.stringify('<')}`);
  });

  test('detects HTML bodies case-insensitively and without a doctype', () => {
    assert.strictEqual(formatFetchError(new Error('<HTML lang="en"><body>x</body></HTML>')), 'response was an HTML page, not the expected resource');
    assert.strictEqual(formatFetchError(new Error('<!DOCTYPE HTML PUBLIC "-//W3C//DTD HTML 4.01//EN"><html></html>')), 'response was an HTML page, not the expected resource');
    assert.strictEqual(formatFetchError(new Error('  \n <!doctype html><html></html>')), 'response was an HTML page, not the expected resource');
  });

  test('does not flag non-HTML messages that merely contain markup', () => {
    assert.strictEqual(formatFetchError(new Error('expected <json> but parse failed')), 'expected <json> but parse failed');
  });

  test('prefixes HTTP status when error.status is present', () => {
    const e = new Error('Not Found');
    e.status = 404;
    assert.strictEqual(formatFetchError(e), 'HTTP 404: Not Found');
  });

  test('truncates long non-HTML messages at the cap', () => {
    const out = formatFetchError(new Error('x'.repeat(500)));
    assert.ok(out.includes('[truncated]'), `expected ${JSON.stringify(out)} to include ${JSON.stringify('[truncated]')}`);
    assert.ok(out.includes('x'.repeat(200)), `expected ${JSON.stringify(out)} to include ${JSON.stringify('x'.repeat(200))}`);
    assert.ok(!out.includes('x'.repeat(201)), `expected ${JSON.stringify(out)} not to include ${JSON.stringify('x'.repeat(201))}`);
    assert.ok(out.length < (250));
  });

  test('collapses multi-line messages to one line', () => {
    const out = formatFetchError(new Error('line one\n   line two\t\tend'));
    assert.strictEqual(out, 'line one line two end');
    assert.ok(!out.includes('\n'), `expected ${JSON.stringify(out)} not to include ${JSON.stringify('\n')}`);
  });

  test('handles null/undefined/string inputs without throwing', () => {
    assert.strictEqual(formatFetchError(null), 'Unknown error');
    assert.strictEqual(formatFetchError(undefined), 'Unknown error');
    assert.strictEqual(formatFetchError('plain string failure'), 'plain string failure');
  });

  test('respects a custom maxLength', () => {
    assert.strictEqual(formatFetchError(new Error('abcdefghij'), 5), 'abcde… [truncated]');
  });
});
