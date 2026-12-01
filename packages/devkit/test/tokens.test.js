/**
 * renderTokens / unresolvedTokens / unresolvedTokensError: the one `{{ path }}`
 * renderer the desktop and extension builds share, the leftover check each
 * build fails on, and the error it fails with.
 */
const { describe, test, expect } = require('@omega.js/devkit/test');

const { renderTokens, unresolvedTokens, unresolvedTokensError } = require('../src/tokens.js');

describe('tokens', () => {
  test('a {{ path }} token renders its value, dot paths included', () => {
    expect(renderTokens('<h1>{{ brand.name }}</h1>', { brand: { name: 'Paperloom' } })).toBe('<h1>Paperloom</h1>');
    expect(renderTokens('{{brand.name}} v{{ app.version }}', { brand: { name: 'Paperloom' }, app: { version: '3.1.4' } })).toBe('Paperloom v3.1.4');
  });

  test('a token nothing resolves stays as written, and a falsy value still renders', () => {
    expect(renderTokens('Hi {{ missing }}!', { brand: {} })).toBe('Hi {{ missing }}!');
    expect(renderTokens('[{{ empty }}|{{ zero }}]', { empty: '', zero: 0 })).toBe('[|0]');
  });

  test('other bracket idioms pass through untouched', () => {
    const text = 'v%%%version%%% [name] ${{ secrets.TOKEN }}';
    expect(renderTokens(text, { version: '1', name: 'x' })).toBe('v%%%version%%% [name] ${{ secrets.TOKEN }}');
  });

  test('unresolvedTokens names each leftover once, as written', () => {
    const rendered = renderTokens('{{ brand.name }} {{ missing }} {{ missing }} {{other.key}}', { brand: { name: 'P' } });
    expect(unresolvedTokens(rendered)).toStrictEqual(['{{ missing }}', '{{other.key}}']);
  });

  test('fully rendered text has no leftovers', () => {
    expect(unresolvedTokens(renderTokens('{{ brand.name }}', { brand: { name: 'P' } }))).toStrictEqual([]);
    expect(unresolvedTokens('')).toStrictEqual([]);
  });

  test('unresolvedTokensError names the view, each leftover, and where to look', () => {
    const err = unresolvedTokensError('src/views/main/index.html', ['{{ missing }}', '{{other.key}}']);
    expect(err instanceof Error).toBe(true);
    expect(err.message).toBe('Cannot build src/views/main/index.html: unresolved token(s) {{ missing }}, {{other.key}}. Check config/omega.json5 and the token spelling');
  });
});
