/**
 * The ONE reader of a model's JSON reply, for every AI provider and the translation
 * engine: it answers an object or an array, or throws naming the provider.
 *
 * It never guesses. Trying each bracket in turn could hand back a small inner piece
 * of a cut-off reply as if it were the whole answer.
 */
const JSON5 = require('json5');

const CLOSING = { '{': '}', '[': ']' };
const QUOTED_LENGTH = 200;

/**
 * Read the JSON out of a reply. Whatever stands before the first bracket and after
 * the last one matching it (code fences, a sentence) falls away.
 *
 * @param {string} [text] - The model's reply.
 * @param {string} provider - The name the error shows, e.g. `openai`.
 * @returns {object|Array} The parsed answer.
 * @throws {Error} When the reply is empty, or holds no object or array that reads whole.
 */
function parseJsonReply(text, provider) {
  const reply = (text || '').trim();

  if (!reply) {
    throw new Error(`${provider} sent no readable JSON: the reply is empty`);
  }

  const start = reply.search(/[{[]/);

  if (start < 0) {
    throw unreadable(provider, 'no object or array in it', reply);
  }

  // A reply that never closes is read to its end, so JSON5 says where it breaks off
  const end = reply.lastIndexOf(CLOSING[reply[start]]);
  const json = end < start ? reply.slice(start) : reply.slice(start, end + 1);

  try {
    return JSON5.parse(json);
  } catch (e) {
    throw unreadable(provider, e.message, reply);
  }
}

function unreadable(provider, reason, reply) {
  return new Error(`${provider} sent no readable JSON: ${reason}. The reply starts: "${reply.slice(0, QUOTED_LENGTH)}"`);
}

module.exports = { parseJsonReply };
