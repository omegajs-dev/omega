/**
 * pollUntil: the one bounded wait. A look that answers ends it with that answer,
 * a miss waits and looks again, a spent budget fails in the caller's own words,
 * and a look that throws ends it at once. Every wait here is a recorded no-op.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');

const { pollUntil } = require('@omega.js/devkit/poll');

/** A `sleepFn` that waits for nothing and keeps how long each wait asked for. */
function recordedSleep() {
  const waits = [];
  return { waits, sleepFn: async (ms) => { waits.push(ms); } };
}

const outOfBudget = (seconds) => `no answer within ${seconds}s`;

describe('poll', () => {
  test('a check that answers on its third look ends the wait with that answer, after two waits', async () => {
    const { waits, sleepFn } = recordedSleep();
    const found = { id: 7 };
    const looks = [];

    const answer = await pollUntil({
      attempts: 5,
      delayMs: 250,
      check: async (attempt) => {
        looks.push(attempt);
        return attempt === 3 ? found : null;
      },
      failure: outOfBudget,
      sleepFn,
    });

    assert.strictEqual(answer, found, 'the check\'s own answer comes back');
    assert.deepStrictEqual(looks, [1, 2, 3], 'each look hears its number, counted from 1');
    assert.deepStrictEqual(waits, [250, 250]);
  });

  test('a check that never answers is looked at once per attempt, with no wait after the last, then fails in the caller\'s words', async () => {
    const { waits, sleepFn } = recordedSleep();
    let looks = 0;

    const wait = pollUntil({ attempts: 3, delayMs: 10, check: () => { looks += 1; return false; }, failure: () => 'the branch never moved', sleepFn });

    await assert.rejects(wait, { message: 'the branch never moved' });
    assert.strictEqual(looks, 3);
    assert.strictEqual(waits.length, 2);
  });

  test('the failure is worded with the whole budget in seconds', async () => {
    const { sleepFn } = recordedSleep();

    await assert.rejects(pollUntil({ attempts: 20, delayMs: 3000, check: () => null, failure: outOfBudget, sleepFn }), { message: 'no answer within 60s' });
  });

  test('a check that throws ends the wait with that same error, after one look', async () => {
    const { waits, sleepFn } = recordedSleep();
    const broken = new Error('GitHub refused the read');
    let looks = 0;

    const wait = pollUntil({ attempts: 5, delayMs: 10, check: async () => { looks += 1; throw broken; }, failure: outOfBudget, sleepFn });

    await assert.rejects(wait, (error) => error === broken);
    assert.strictEqual(looks, 1);
    assert.deepStrictEqual(waits, []);
  });
});
