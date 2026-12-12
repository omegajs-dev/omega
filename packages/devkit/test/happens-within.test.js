const assert = require('node:assert/strict');
const { describe, test, happensWithin } = require('@omega.js/devkit/test');
const { setTimeout: delay } = require('node:timers/promises');

describe('happensWithin', () => {
  test('is true once a look passes', async (t) => {
    let looks = 0;
    const look = async () => { looks += 1; assert.ok(looks > 2, 'not yet'); };

    assert.strictEqual(await happensWithin(t, look, { interval: 5 }), true);
  });

  test('is false when no look passes in the window', async (t) => {
    assert.strictEqual(await happensWithin(t, async () => assert.fail('never'), { timeout: 50, interval: 5 }), false);
  });

  test('a look in flight as the window ends is the last one', async (t) => {
    let looks = 0;
    const look = async () => {
      looks += 1;
      if (looks === 2) await delay(600);
      assert.fail('never');
    };

    assert.strictEqual(await happensWithin(t, look, { timeout: 300, interval: 5 }), false);
    await delay(900);
    assert.strictEqual(looks, 2, 'a look ran after the window ended, and its timer would hold the process open');
  });

  test('a window that ends before any look finished throws, since nothing was seen', async (t) => {
    const look = async () => { await delay(200); assert.fail('never'); };

    await assert.rejects(happensWithin(t, look, { timeout: 50, interval: 5 }), /waitFor\(\) timed out/);
  });

  test('a look that throws anything but a failed check throws', async (t) => {
    const look = async () => { throw new TypeError('broken look'); };

    await assert.rejects(happensWithin(t, look, { timeout: 50, interval: 5 }), (error) => error.cause instanceof TypeError);
  });
});
