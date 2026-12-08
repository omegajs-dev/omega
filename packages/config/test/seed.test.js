/**
 * Layer-aware seeding tests — the seed-mode resolution the four framework
 * setups branch on (friction #1: a brand target scaffolds NO local-layer config).
 */
const assert = require('node:assert/strict');
const { describe, test, writeTree } = require('@omega.js/devkit/test');
const path = require('node:path');

const { resolveSeedMode } = require('../src/index.js');

describe('seed', () => {
  test('resolveSeedMode: brand target → brand mode; standalone dir → standalone; functions/ normalizes', () => {
    const root = writeTree({
      'brand/config/omega.json5': `{ brand: { id: 'acme' } }`,
      'brand/targets/site/package.json': '{}',
      'brand/targets/backend/functions/package.json': '{}',
      'standalone/package.json': '{}',
    }, 'omega-config-seed-mode-');

    const brandRoot = path.join(root, 'brand');

    const inBrand = resolveSeedMode(path.join(brandRoot, 'targets', 'site'));
    assert.deepStrictEqual(inBrand, { standalone: false, brandRoot });

    const fromFunctions = resolveSeedMode(path.join(brandRoot, 'targets', 'backend', 'functions'));
    assert.deepStrictEqual(fromFunctions, { standalone: false, brandRoot });

    const standalone = resolveSeedMode(path.join(root, 'standalone'));
    assert.deepStrictEqual(standalone, { standalone: true, brandRoot: null });
  });
});
