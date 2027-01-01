/**
 * A refusal's own words, without the tag the backend ends each one with, such as
 * `(manager/KNvy…)`: it names the request, so it is another one each time.
 *
 * `_`-prefixed, so the runner never discovers it as a suite.
 *
 * @param {string} text - What the backend answered
 * @returns {string} The sentence alone
 */
module.exports = (text) => text.replace(/ \([^()]*\)$/, '');
