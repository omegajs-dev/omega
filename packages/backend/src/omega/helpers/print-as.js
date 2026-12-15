/**
 * What a print of a backend object shows: a short list of safe facts, never its
 * contents. A class built on secrets (the instance, a ctx, a request service)
 * answers every printer with its summary instead of its fields.
 *
 * Allow-list, like `projectUserForLog`: a secret added to a class later stays
 * off every print until somebody puts it in the summary deliberately.
 */
const util = require('util');

/**
 * Give a class the two hooks every printer honours: `util.inspect.custom`
 * (`console.log`, `util.inspect`, `util.format`) and `toJSON` (`JSON.stringify`,
 * the Firebase logger, Sentry). Both answer `summary(instance)`; neither is enumerable.
 * @param {Function} Class - the class whose instances print as their summary.
 * @param {Function} summary - (instance) => a plain object of safe facts; never throws.
 * @returns {Function} the class.
 */
function printAs(Class, summary) {
  const answer = function () {
    return summary(this);
  };

  Object.defineProperty(Class.prototype, util.inspect.custom, { value: answer, enumerable: false, configurable: true, writable: true });
  Object.defineProperty(Class.prototype, 'toJSON', { value: answer, enumerable: false, configurable: true, writable: true });

  return Class;
}

module.exports = printAs;
