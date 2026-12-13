/**
 * renderTokens / unresolvedTokens / unresolvedTokensError: the one `{{ path }}`
 * renderer the desktop and extension builds share, the leftover check each
 * build fails on, and the error it fails with.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');

const { renderTokens, unresolvedTokens, unresolvedTokensError } = require('../../src/tokens.js');

describe('tokens', () => {
  test('a {{ path }} token renders its value, dot paths included', () => {
    assert.strictEqual(renderTokens('<h1>{{ brand.name }}</h1>', { brand: { name: 'Paperloom' } }), '<h1>Paperloom</h1>');
    assert.strictEqual(renderTokens('{{brand.name}} v{{ app.version }}', { brand: { name: 'Paperloom' }, app: { version: '3.1.4' } }), 'Paperloom v3.1.4');
  });

  test('a token nothing resolves stays as written, and a falsy value still renders', () => {
    assert.strictEqual(renderTokens('Hi {{ missing }}!', { brand: {} }), 'Hi {{ missing }}!');
    assert.strictEqual(renderTokens('[{{ empty }}|{{ zero }}]', { empty: '', zero: 0 }), '[|0]');
  });

  test('other bracket idioms pass through untouched', () => {
    const text = 'v%%%version%%% [name] ${{ secrets.TOKEN }}';
    assert.strictEqual(renderTokens(text, { version: '1', name: 'x' }), 'v%%%version%%% [name] ${{ secrets.TOKEN }}');
  });

  test('unresolvedTokens names each leftover once, as written', () => {
    const rendered = renderTokens('{{ brand.name }} {{ missing }} {{ missing }} {{other.key}}', { brand: { name: 'P' } });
    assert.deepStrictEqual(unresolvedTokens(rendered), ['{{ missing }}', '{{other.key}}']);
  });

  test('fully rendered text has no leftovers', () => {
    assert.deepStrictEqual(unresolvedTokens(renderTokens('{{ brand.name }}', { brand: { name: 'P' } })), []);
    assert.deepStrictEqual(unresolvedTokens(''), []);
  });

  test('unresolvedTokensError names the view, each leftover, and where to look', () => {
    const err = unresolvedTokensError('src/views/main/index.html', ['{{ missing }}', '{{other.key}}']);
    assert.strictEqual(err instanceof Error, true);
    assert.strictEqual(err.message, 'Cannot build src/views/main/index.html: unresolved token(s) {{ missing }}, {{other.key}}. Check config/omega.json5 and the token spelling');
  });
});
