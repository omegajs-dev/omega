/**
 * mapLimited: the one bounded pool. Never more than `size` workers in flight,
 * results in the items' order whatever order they finish in, every item at
 * once when the size passes the length, and a worker's rejection is the call's,
 * after which no new item starts.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');

const { mapLimited } = require('@omega.js/devkit/map-limited');

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** A worker that counts how many of its calls are in flight, keeping the peak. */
function trackedWorker(ms) {
  const stats = { inFlight: 0, peak: 0 };
  const worker = async (item) => {
    stats.inFlight++;
    stats.peak = Math.max(stats.peak, stats.inFlight);
    await wait(ms);
    stats.inFlight--;
    return item;
  };
  return { stats, worker };
}

describe('map-limited', () => {
  test('20 items at size 4: never more than 4 in flight, and the pool fills to 4', async () => {
    const items = Array.from({ length: 20 }, (_, i) => i);
    const { stats, worker } = trackedWorker(5);

    await mapLimited(items, 4, worker);

    assert.strictEqual(stats.peak, 4, 'the in-flight peak');
    assert.strictEqual(stats.inFlight, 0, 'nothing left in flight once the call resolves');
  });

  test('later items finish first: the results still sit in the items\' order', async () => {
    const items = [1, 2, 3, 4, 5];
    const finished = [];

    const results = await mapLimited(items, 5, async (item) => {
      await wait((6 - item) * 5);
      finished.push(item);
      return `r${item}`;
    });

    assert.deepStrictEqual(finished, [5, 4, 3, 2, 1], 'the later items did finish first');
    assert.deepStrictEqual(results, ['r1', 'r2', 'r3', 'r4', 'r5'], 'results by item position, not completion');
  });

  test('a size past the length runs every item at once', async () => {
    const items = ['a', 'b', 'c', 'd', 'e', 'f'];
    const { stats, worker } = trackedWorker(5);

    const results = await mapLimited(items, 50, worker);

    assert.strictEqual(stats.peak, 6, 'the in-flight peak is the whole list');
    assert.deepStrictEqual(results, ['a', 'b', 'c', 'd', 'e', 'f']);
  });

  test('a rejecting worker rejects the whole call with that error', async () => {
    const items = [1, 2, 3, 4, 5, 6];

    const pending = mapLimited(items, 2, async (item) => {
      await wait(2);
      if (item === 3) throw new Error('worker failed on 3');
      return item;
    });

    await assert.rejects(pending, { message: /worker failed on 3/ });
  });

  test('a-rejection-stops-later-items-from-starting', async () => {
    const items = Array.from({ length: 20 }, (_, i) => i);
    const started = new Set();

    const pending = mapLimited(items, 2, async (item) => {
      started.add(item);
      if (item === 1) {
        await wait(5);
        throw new Error('worker failed on 1');
      }
      await wait(20);
      return item;
    });

    await assert.rejects(pending, { message: /worker failed on 1/ });
    await wait(60);

    assert.deepStrictEqual([...started].sort((a, b) => a - b), [0, 1], 'only the two items in flight at the rejection ever started');
  });
});
