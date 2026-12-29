/**
 * `shuffle(list)`: the one random order of the stack. The feeds and the links of a blog article, a
 * development build's sample of a collection and the reasons in a dialog are put in order by it.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');

describe('shuffle', () => {
  test('each of five items stands at each of the five places about equally often', () => {
    const { shuffle } = require('../../src/modules/shuffle.js');
    const items = ['a', 'b', 'c', 'd', 'e'];
    const rounds = 100_000;
    const counts = Object.fromEntries(items.map((item) => [item, items.map(() => 0)]));

    for (let round = 0; round < rounds; round += 1) {
      shuffle(items).forEach((item, place) => { counts[item][place] += 1; });
    }

    // Even is 20%, and one point off it is almost eight standard deviations here: chance never fails this
    const uneven = Object.entries(counts).flatMap(([item, places]) => places
      .map((count, place) => ({ item, place, share: count / rounds }))
      .filter(({ share }) => share < 0.19 || share > 0.21));
    assert.deepStrictEqual(uneven, []);
  });

  test('the answer is a new list with the same items, and the given one keeps its order', () => {
    const { shuffle } = require('../../src/modules/shuffle.js');
    const given = Array.from({ length: 50 }, (entry, index) => index);

    const shuffled = shuffle(given);

    assert.notStrictEqual(shuffled, given);
    assert.deepStrictEqual([...shuffled].sort((a, b) => a - b), Array.from({ length: 50 }, (entry, index) => index));
    assert.deepStrictEqual(given, Array.from({ length: 50 }, (entry, index) => index));
  });

  test('an empty list and a list of one are answered as they are', () => {
    const { shuffle } = require('../../src/modules/shuffle.js');

    assert.deepStrictEqual(shuffle([]), []);
    assert.deepStrictEqual(shuffle(['only']), ['only']);
  });
});
