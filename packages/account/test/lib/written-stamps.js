/**
 * A resolved account with every stamp the resolver wrote from the clock named
 * instead of dated, so two resolutions made at two instants compare whole.
 */
const isPlain = (value) => Object.prototype.toString.call(value) === '[object Object]';

/**
 * Name the stamps written between `started` and now; every other value, a fixture's own date among them, stays.
 * @param {*} value - a resolved account, or any node of one
 * @param {number} started - `Date.now()`, read before the resolution
 * @returns {*} a copy, its key order kept
 */
function nameWrittenStamps(value, started) {
  if (Array.isArray(value)) {
    return value.map((item) => nameWrittenStamps(item, started));
  }
  if (isPlain(value)) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, nameWrittenStamps(item, started)]));
  }
  // Both halves of a written stamp name a whole second, so the first one can be `started`'s own
  const first = Math.floor(started / 1000);
  if (Number.isInteger(value) && value >= first && value <= Math.floor(Date.now() / 1000)) {
    return '<written unix>';
  }
  if (typeof value === 'string' && /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(value) && Date.parse(value) >= first * 1000 && Date.parse(value) <= Date.now()) {
    return '<written iso>';
  }
  return value;
}

module.exports = { nameWrittenStamps };
