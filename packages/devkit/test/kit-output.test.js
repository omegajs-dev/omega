/**
 * `marked(text, mark, name)` and `totals(text)` from the door: a case line and
 * the totals line read back out of what the kit's runner printed.
 */
const assert = require('node:assert/strict');
const { describe, test, marked, totals } = require('@omega.js/devkit/test');

const OUTPUT = [
  '▶ test/a.test.js',
  '',
  '[a]',
  '  ✓ keeps alpha',
  '  ✗ drops beta',
  '',
  '1 passed, 1 failed (0.2s, 1 suite)',
].join('\n');

describe('kit output', () => {
  test('marked finds a case by its mark and its whole name, never a part of either', () => {
    assert.strictEqual(marked(OUTPUT, '✓', 'keeps alpha'), true);
    assert.strictEqual(marked(OUTPUT, '✗', 'drops beta'), true);
    assert.strictEqual(marked(OUTPUT, '✗', 'keeps alpha'), false, 'the wrong mark is no match');
    assert.strictEqual(marked(OUTPUT, '✓', 'keeps'), false, 'a name prefix is no match');
  });

  test('totals reads the counts off the totals line, and null when the run printed none', () => {
    assert.deepStrictEqual(totals(OUTPUT), { passed: 1, failed: 1 });
    assert.strictEqual(totals('No suite matches test/nowhere'), null);
  });
});
