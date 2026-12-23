/**
 * pollUntil(options): the one bounded wait on GitHub. It looks, waits and looks
 * again, a fixed number of times, and fails in the caller's own words once the
 * budget is spent.
 */

const { setTimeout: delay } = require('node:timers/promises');

/**
 * Look until a check answers.
 * @param {object} options - Options.
 * @param {number} options.attempts - How many looks it gets.
 * @param {number} options.delayMs - The wait between two looks.
 * @param {function(number): *} options.check - One look, handed its number, counted from 1. A truthy
 *   answer ends the wait, any other is a miss, and one that throws ends the wait with that error.
 * @param {function(number): string} options.failure - The failure's text, handed the budget in seconds.
 * @param {function(number): Promise<void>} [options.sleepFn] - The wait itself (tests).
 * @returns {Promise<*>} What the check answered.
 * @throws {Error} `failure`'s text when no look answered.
 */
async function pollUntil({ attempts, delayMs, check, failure, sleepFn = delay }) {
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const answer = await check(attempt);
    if (answer) return answer;
    // The last look has nothing left to wait for.
    if (attempt < attempts) await sleepFn(delayMs);
  }

  throw new Error(failure(Math.round((attempts * delayMs) / 1000)));
}

module.exports = { pollUntil };
