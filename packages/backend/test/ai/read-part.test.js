/**
 * `readPart(json)`: the value of a JSON text that may break off anywhere, so a page shows an answer
 * while it is written. What it answers is always true of the whole: a text as far as it goes,
 * and anything else only once it is over.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { readPart } = require('../../dist/omega/libraries/ai/read-part.js');

/** Whether <part> is as much of <whole> as was written: all of it, or cut in the last text it holds. */
function isPartOf(part, whole) {
  if (typeof part === 'string') return typeof whole === 'string' && whole.startsWith(part) && part.isWellFormed() && (part !== '' || whole === '');
  if (part === null || typeof part !== 'object') return part === whole;
  if (whole === null || typeof whole !== 'object' || Array.isArray(part) !== Array.isArray(whole)) return false;

  // An empty list or object says that there is nothing in it, which holds for an empty one alone
  const [names, all] = [Object.keys(part), Object.keys(whole)];
  if (names.length === 0) return all.length === 0;

  return names.every((name, at) => name === all[at] && (at === names.length - 1 ? isPartOf(part[name], whole[name]) : isSame(part[name], whole[name])));
}

const isSame = (one, other) => JSON.stringify(one) === JSON.stringify(other);

describe('read-part', () => {
  const ANSWER = {
    steps: ['Take 3 from "both" sides.\n\tThen \\ look', 'Divide 🐝 by 2'],
    table: [['x', 12, -0.5], [true, false, null], []],
    score: 1200,
    small: 1.5e-7,
    more: { hint: 'Größe', none: {}, blank: '' },
    last: 42,
  };

  for (const [named, json] of [
    ['as it is sent', JSON.stringify(ANSWER)],
    ['spread over lines', JSON.stringify(ANSWER, null, 2)],
    // As some models write it, a sign past the first 65,536 in two halves
    ['with its signs escaped', JSON.stringify(ANSWER).replace(/[^ -~]/g, (sign) => `\\u${sign.charCodeAt(0).toString(16).padStart(4, '0')}`)],
  ]) {
    test(`every cut of an answer ${named} reads as a true part of it, and the whole as the answer`, () => {
      const signs = [...json];
      const read = signs.map((sign, at) => readPart(signs.slice(0, at + 1).join('')));

      const untrue = read.filter((part) => part !== undefined && !isPartOf(part, ANSWER));
      assert.deepStrictEqual(untrue, []);
      assert.deepStrictEqual(read.at(-1), ANSWER);
      assert.ok(new Set(read.map((part) => JSON.stringify(part))).size > 60, 'and it grows by nearly each letter');
    });
  }

  test('a text that is still being written is read as far as it goes', () => {
    assert.deepStrictEqual(readPart('{"steps":["Take 3","Div'), { steps: ['Take 3', 'Div'] });
    assert.strictEqual(readPart('"Once upon'), 'Once upon');
  });

  test('a number is nothing until the next sign shows that it is over', () => {
    assert.strictEqual(readPart('{"score":1'), undefined);
    assert.deepStrictEqual(readPart('{"score":12,'), { score: 12 });
  });

  test('a name stands only together with its value', () => {
    assert.deepStrictEqual(readPart('{"steps":["a"],"hi'), { steps: ['a'] });
    assert.deepStrictEqual(readPart('{"steps":["a"],"hint":'), { steps: ['a'] });
  });

  test('a text in which nothing stands yet is nothing', () => {
    assert.deepStrictEqual(['', '{', '{"steps":[', '{"steps":["'].map((json) => readPart(json)), [undefined, undefined, undefined, undefined]);
  });
});
