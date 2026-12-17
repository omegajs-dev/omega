/**
 * The one { timestamp, timestampUNIX } builder for a moment held as a whole UNIX
 * second: both halves name that same second, so the ISO half never carries a
 * millisecond the UNIX half drops.
 */

/**
 * @param {number} [unix] - The moment in UNIX seconds (defaults to now)
 * @returns {{ timestamp: string, timestampUNIX: number }}
 */
function stamp(unix = Math.floor(Date.now() / 1000)) {
  return {
    timestamp: new Date(unix * 1000).toISOString(),
    timestampUNIX: unix,
  };
}

module.exports = { stamp };
