/**
 * The parts of a reply that is still being written, for every provider: each hands over the
 * raw text so far, and the caller's `onPart` hears what `content` will be, as far as it goes.
 */
const { inTime } = require('../in-time.js');
const { readPart } = require('./read-part.js');

/**
 * Make the parts of one reply.
 * @param {object} options - The request's options
 * @param {function(*): void} options.onPart - Hears each part, never the same one twice
 * @param {'json'|'text'} [options.response] - `json` hands over the object or list so far
 * @returns {{ text: function(string): void, end: function(*): void }} `text(soFar)` takes the raw
 *   text from its first letter on, `end(content)` the answer itself, which is always the last part
 */
function createParts({ onPart, response }) {
  let told;

  function tell(part) {
    const json = JSON.stringify(part);

    if (part !== undefined && part !== '' && json !== told) {
      told = json;
      onPart(part);
    }
  }

  return {
    text(soFar) {
      if (response !== 'json') {
        tell(soFar);
        return;
      }

      // Where parseJsonReply() starts too: a sentence or a code fence may stand before it
      const start = soFar.search(/[{[]/);

      if (start >= 0) {
        tell(readPart(soFar.slice(start)));
      }
    },

    end(content) {
      // A turn that calls a tool answers its raw text, which is no part of a JSON answer
      if (response !== 'json' || typeof content !== 'string') {
        tell(content);
      }
    },
  };
}

/**
 * Hold a streamed reply to its time limit, to its last word: the clients that send the request
 * stop their own clock once the reply begins.
 * @param {Promise<object>} reply - The whole reply
 * @param {object} options
 * @param {number} options.timeout - How long it may take, in milliseconds
 * @param {string} options.provider - The name the error shows
 * @param {function(): void} options.stop - Ends the request when it is late
 * @returns {Promise<object>} The reply
 * @throws {Error} Its own error, or the one that says it was late
 */
function wholeInTime(reply, { timeout, provider, stop }) {
  return inTime(reply, { limit: timeout, late: `${provider}: the reply was not whole after ${timeout / 1000} seconds`, stop });
}

module.exports = { createParts, wholeInTime };
