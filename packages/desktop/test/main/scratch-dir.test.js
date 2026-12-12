// The app door's scratchDir(): each call answers a fresh folder of the in-app
// call's own, and the call's runner removes every one when the call ends.

const fs = require('fs');
const assert = require('node:assert/strict');
const { describe, after, inApp, scratchDir } = require('@omega.js/desktop/test');

describe('the app door hands a scratch folder (main)', () => {
  const made = [];
  after(() => {
    assert.deepEqual(made.filter((dir) => fs.existsSync(dir)), [], 'scratch folders left after the call');
  });

  inApp('main', ({ test }) => {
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
