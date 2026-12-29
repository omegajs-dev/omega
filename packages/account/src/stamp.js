/**
 * stamp: the one builder of a stored date, the `{ timestamp, timestampUNIX }` pair (an ISO
 * text and a UNIX second). Both halves name one whole second, rounded down, so a reader
 * comparing either one sees the same moment.
 */

// A calendar date, alone (midnight UTC) or with a time that names its offset: without one
// the text does not say which moment it is
const ISO_TEXT = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2}))?$/;

/** Whether the calendar has the day an ISO text opens with: Date.parse() reads 31 February as 3 March. */
function isDay(text) {
  const day = text.slice(0, 10);

  return new Date(day).toJSON() === `${day}T00:00:00.000Z`;
}

/** The milliseconds a moment names, or NaN when it names none. */
function millisecondsOf(moment) {
  if (typeof moment === 'number') {
    return moment * 1000;
  }

  if (moment instanceof Date) {
    return moment.getTime();
  }

  return typeof moment === 'string' && ISO_TEXT.test(moment) && isDay(moment) ? Date.parse(moment) : NaN;
}

/**
 * @param {...(number|Date|string)} given - The moment: a UNIX second, a Date or an ISO
 *   text. None given is now; an explicit `undefined` is unreadable, so a missing field is never now.
 * @returns {{ timestamp: string, timestampUNIX: number }}
 * @throws {Error} on a moment it cannot read
 */
function stamp(...given) {
  const moment = given.length ? given[0] : new Date();
  const timestampUNIX = Math.floor(millisecondsOf(moment) / 1000);
  const date = new Date(timestampUNIX * 1000);

  if (Number.isNaN(date.getTime())) {
    throw new Error(`stamp: unreadable moment ${moment}`);
  }

  return { timestamp: date.toISOString(), timestampUNIX };
}

module.exports = { stamp };
