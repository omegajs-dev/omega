/**
 * The same value with the keys of every object in it in the reverse order, as a
 * server or a file may answer it. A list keeps its order.
 *
 * @param {*} value - Any JSON value
 * @returns {*} A copy of its own
 */
function reversedKeys(value) {
  if (Array.isArray(value)) return value.map(reversedKeys);
  if (typeof value !== 'object' || value === null) return value;

  return Object.fromEntries(Object.entries(value).reverse().map(([key, item]) => [key, reversedKeys(item)]));
}

module.exports = { reversedKeys };
