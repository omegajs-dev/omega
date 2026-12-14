/**
 * The seed's waits for an auth trigger, run through without their length: each
 * sleep between two looks (500 ms or less) ends at once until the case ends, so
 * a trigger that never answers is seen out on the count of looks alone.
 */

/**
 * @param {object} t - The case
 */
function fastPolls(t) {
  const realTimeout = globalThis.setTimeout;
  t.mock.method(globalThis, 'setTimeout', (fn, ms, ...args) => realTimeout(fn, ms <= 500 ? 0 : ms, ...args));
}

module.exports = { fastPolls };
