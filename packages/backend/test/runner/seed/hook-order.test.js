/**
 * Test: `frameworkFirst`, the one order a seed reads `test/_init.js` hooks in.
 * A test run hands its roots in run order (the brand's scope first under
 * `--scope=all`); the seed reads the framework's first, as the emulator verb's
 * testRoots lists them, so a project persona of the same id is the one seeded.
 */
const assert = require('node:assert/strict');
const { frameworkFirst, testRoots } = require('../../../dist/test/seed.js');
const { describe, test } = require('@omega.js/backend/test');

describe('the seed reads _init.js hooks framework first', () => {
  test('a run\'s brand-first roots are read with the framework\'s first, the rest in their order', () => {
    const brand = { dir: '/target/test', label: 'brand' };
    const framework = { dir: '/backend/test', label: 'framework' };

    assert.deepStrictEqual(frameworkFirst([brand, framework]), [framework, brand]);
    assert.deepStrictEqual(frameworkFirst([brand]), [brand]);
    assert.deepStrictEqual(frameworkFirst([framework]), [framework]);
  });

  test('the emulator verb\'s roots are already in that order', () => {
    const roots = testRoots('/target');

    assert.deepStrictEqual(frameworkFirst(roots), roots);
  });
});
