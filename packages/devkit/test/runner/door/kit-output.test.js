/**
 * `marked(text, mark, name)`, `fileBlock(text, file)`, `marksOf(text, file)`,
 * `failureOf(text, name)` and `totals(text)` from the door: a case line, one file's
 * block and its case lines, a failed case's lines and the totals line read back out of what the kit's runner printed.
 */
const assert = require('node:assert/strict');
const { describe, test, marked, fileBlock, marksOf, failureOf, totals } = require('@omega.js/devkit/test');

const OUTPUT = [
  '▶ test/a.test.js (0.1s)',
  '',
  '[a]',
  '  ✓ keeps alpha',
  '  ✗ drops beta',
  '',
  '1 passed, 1 failed (0.2s, 1 suite)',
].join('\n');

const TWO_FILES = [
  '▶ test/a.test.js (0.1s)',
  '  ✓ keeps alpha',
  '▶ test/b.test.js (0.1s)',
  '  ✗ drops beta',
  '    the reason',
  '1 passed, 1 failed (0.2s, 2 suites)',
].join('\n');

describe('kit output', () => {
  test('marked finds a case by its mark and its whole name, never a part of either', () => {
    assert.strictEqual(marked(OUTPUT, '✓', 'keeps alpha'), true);
    assert.strictEqual(marked(OUTPUT, '✗', 'drops beta'), true);
    assert.strictEqual(marked(OUTPUT, '✗', 'keeps alpha'), false, 'the wrong mark is no match');
    assert.strictEqual(marked(OUTPUT, '✓', 'keeps'), false, 'a name prefix is no match');
  });

  test('fileBlock answers one file\'s block, up to the next file or the totals, and empty for a file that never printed', () => {
    assert.strictEqual(fileBlock(TWO_FILES, 'test/a.test.js'), '▶ test/a.test.js (0.1s)\n  ✓ keeps alpha');
    assert.strictEqual(fileBlock(TWO_FILES, 'test/b.test.js'), '▶ test/b.test.js (0.1s)\n  ✗ drops beta\n    the reason');
    assert.strictEqual(marked(fileBlock(TWO_FILES, 'test/b.test.js'), '✓', 'keeps alpha'), false, 'another file\'s case is outside the block');
    assert.strictEqual(fileBlock(TWO_FILES, 'test/c.test.js'), '');
  });

  test('marksOf answers one file\'s case lines in order, with no heading, detail or other file\'s case, and none for a file that never printed', () => {
    const text = [
      '▶ test/a.test.js (0.1s)',
      '  ✓ keeps alpha',
      '▶ test/b.test.js (0.1s)',
      '[b]',
      '  ✗ drops beta',
      '    the reason',
      '  ⊘ needs gamma: no gamma here',
      '  ✓ keeps delta',
      '2 passed, 1 failed, 1 case skipped (0.2s, 2 suites)',
      '  ⊘ test/b.test.js › b › needs gamma: no gamma here',
    ].join('\n');
    assert.deepStrictEqual(marksOf(text, 'test/b.test.js'), ['✗ drops beta', '⊘ needs gamma: no gamma here', '✓ keeps delta']);
    assert.deepStrictEqual(marksOf(text, 'test/c.test.js'), []);
  });

  test('failureOf answers the lines under a failed case, up to the next case or heading, and empty for a case that did not fail', () => {
    const block = [
      '▶ test/c.test.js (0.1s)',
      '  ✓ opens the cart',
      '  ✗ pays',
      '    Expected values to be strictly equal:',
      '',
      '    3 !== 2',
      '',
      '[refunds]',
      '  ✗ refunds',
      '    the card is gone',
      '  ✓ closes the cart',
    ].join('\n');

    assert.strictEqual(failureOf(block, 'pays'), 'Expected values to be strictly equal:\n\n3 !== 2');
    assert.strictEqual(failureOf(block, 'refunds'), 'the card is gone');
    assert.strictEqual(failureOf(block, 'opens the cart'), '');
  });

  test('totals reads the counts off the totals line, and null when the run printed none', () => {
    assert.deepStrictEqual(totals(OUTPUT), { passed: 1, failed: 1 });
    assert.strictEqual(totals('No suite matches test/nowhere'), null);
  });
});
