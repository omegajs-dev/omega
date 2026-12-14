// The scratchDir() a main call is handed, here in an ES suite: each call answers a
// fresh folder of the in-app call's own, and its runner removes every one when the call ends.

import fs from 'node:fs';
import assert from 'node:assert/strict';
import { describe, after, inApp } from '@omega.js/desktop/test';

describe('a main call is handed a scratch folder', () => {
  const made = [];
  after(() => {
    assert.deepEqual(made.filter((dir) => fs.existsSync(dir)), [], 'scratch folders left after the call');
  });

  inApp('main', ({ test, scratchDir }) => {
    test('each scratchDir() is a new empty folder', () => {
      const first = scratchDir();
      const second = scratchDir();
      return {
        first,
        second,
        firstEmpty: fs.readdirSync(first).length === 0,
        secondEmpty: fs.readdirSync(second).length === 0,
      };
    }, ({ first, second, firstEmpty, secondEmpty }) => {
      made.push(first, second);
      assert.notStrictEqual(first, second);
      assert.strictEqual(firstEmpty, true);
      assert.strictEqual(secondEmpty, true);
    });
  });
});
