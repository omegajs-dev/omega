/**
 * The one spelling of a config path: keys joined with `.`, a list position in
 * brackets. keyPath and itemPath build it, pathSteps alone reads it back.
 */
const { describe, test, expect } = require('@omega.js/devkit/test');

const { keyPath, itemPath, pathSteps, spellSteps } = require('../src/paths.js');

describe('paths', () => {
  test('keyPath: a key at the root is the key alone, under a parent it joins with a dot', () => {
    expect(keyPath('', 'seo')).toBe('seo');
    expect(keyPath('seo.github', 'content')).toBe('seo.github.content');
  });

  test('itemPath: a list position is spelled in brackets', () => {
    expect(itemPath('seo.github.content', 0)).toBe('seo.github.content[0]');
  });

  test('pathSteps: a bracketed position reads back as a number step', () => {
    expect(pathSteps('seo.github.content[0].org')).toStrictEqual(['seo', 'github', 'content', 0, 'org']);
  });

  test('the builders and the parser round-trip', () => {
    const built = keyPath(itemPath(keyPath(keyPath(keyPath('', 'seo'), 'github'), 'content'), 0), 'org');

    expect(built).toBe('seo.github.content[0].org');
    expect(pathSteps(built)).toStrictEqual(['seo', 'github', 'content', 0, 'org']);
    expect(spellSteps(['seo', 'github', 'content', 0, 'org'])).toBe(built);

    // A path with no position: its steps join back to the same path
    expect(pathSteps('marketing.campaigns.enabled')).toStrictEqual(['marketing', 'campaigns', 'enabled']);
    expect(pathSteps('marketing.campaigns.enabled').join('.')).toBe('marketing.campaigns.enabled');
  });
});
