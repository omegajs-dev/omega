/**
 * A run's hearStop that the case asks by hand: a real one hears the signals of the whole test
 * process, and one sent there would end the other cases too.
 */
const { stopError } = require('../../src/stop-signals.js');

/**
 * @returns {object} hearStop's shape, and `stopNow(signal)`, the case's own ask
 */
function askedStop() {
  const { promise: asked, resolve } = Promise.withResolvers();
  let ask = null;
  return {
    asked,
    ask: () => ask,
    throwIfAsked: async () => {
      if (ask !== null) throw stopError(ask.signal);
    },
    unhear: () => {},
    stopNow: (signal) => {
      ask = { signal, rows: [] };
      resolve(ask);
    },
  };
}

module.exports = { askedStop };
