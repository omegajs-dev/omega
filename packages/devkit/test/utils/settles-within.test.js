const assert = require('node:assert/strict');
const { describe, test, run, SPAWN_TIMEOUT } = require('@omega.js/devkit/test');
const { settlesWithin } = require('../../src/settles-within.js');

const HELPER = JSON.stringify(require.resolve('../../src/settles-within.js'));

describe('settlesWithin', () => {
  test('answers whether the promise resolved in its time, and passes a rejection on', async () => {
    assert.strictEqual(await settlesWithin(Promise.resolve('value'), 1000), true);
    assert.strictEqual(await settlesWithin(new Promise(() => {}), 10), false);
    await assert.rejects(() => settlesWithin(Promise.reject(new Error('the wait broke')), 1000), /the wait broke/);
  });

  test('a wait that was won, or that rejected, never holds the process open for the rest of its time', () => {
    for (const promise of ['Promise.resolve()', "Promise.reject(new Error('the wait broke'))"]) {
      const { status, timedOut, output } = run(process.execPath, ['-e', `require(${HELPER}).settlesWithin(${promise}, ${SPAWN_TIMEOUT * 10}).catch(() => {})`], { timeout: SPAWN_TIMEOUT });
      assert.deepStrictEqual({ status, timedOut }, { status: 0, timedOut: false }, output);
    }
  });
});
