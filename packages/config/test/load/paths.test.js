/**
 * The one spelling of a config path: keys joined with `.`, a list position in
 * brackets. keyPath and itemPath build it, pathSteps alone reads it back.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');

const { keyPath, itemPath, pathSteps, spellSteps, getAtPath } = require('../../src/paths.js');

describe('paths', () => {
  test('keyPath: a key at the root is the key alone, under a parent it joins with a dot', () => {
    assert.strictEqual(keyPath('', 'seo'), 'seo');
    assert.strictEqual(keyPath('seo.github', 'content'), 'seo.github.content');
  });

  test('itemPath: a list position is spelled in brackets', () => {
    assert.strictEqual(itemPath('seo.github.content', 0), 'seo.github.content[0]');
  });

  test('pathSteps: a bracketed position reads back as a number step', () => {
    assert.deepStrictEqual(pathSteps('seo.github.content[0].org'), ['seo', 'github', 'content', 0, 'org']);
  });

  test('the builders and the parser round-trip', () => {
    const built = keyPath(itemPath(keyPath(keyPath(keyPath('', 'seo'), 'github'), 'content'), 0), 'org');

    assert.strictEqual(built, 'seo.github.content[0].org');
    assert.deepStrictEqual(pathSteps(built), ['seo', 'github', 'content', 0, 'org']);
    assert.strictEqual(spellSteps(['seo', 'github', 'content', 0, 'org']), built);

    // A path with no position: its steps join back to the same path
    assert.deepStrictEqual(pathSteps('marketing.campaigns.enabled'), ['marketing', 'campaigns', 'enabled']);
    assert.strictEqual(pathSteps('marketing.campaigns.enabled').join('.'), 'marketing.campaigns.enabled');
  });

  test('getAtPath: a [key=value] step picks an object holding the key, never a list by its own length', () => {
    const products = [['a', 'b'], { length: '2', name: 'Plus' }];

    assert.strictEqual(getAtPath({ products }, 'products[length=2].name'), 'Plus');
  });
});
