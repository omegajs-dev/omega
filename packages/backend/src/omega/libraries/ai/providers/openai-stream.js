/**
 * A reply of OpenAI's Responses API as it is written: server-sent events, of which the last one
 * carries the whole reply, in the shape a request with no stream answers.
 * https://developers.openai.com/api/docs/guides/streaming-responses
 */
const { EventSourceParserStream } = require('eventsource-parser/stream');
const { wholeInTime } = require('../parts.js');

// The events that end a reply well: a cut-off one, by its token limit say, is whole for OpenAI
const ENDS = ['response.completed', 'response.incomplete'];

/**
 * Read a streamed reply to its end.
 * @param {Response|Promise<Response>} response - The answer to the request, or the request under way
 * @param {object} options
 * @param {function(string): void} options.onText - Hears the text so far, each time there is more
 * @param {number} options.timeout - How long the reply may take to its last word, in milliseconds
 * @returns {Promise<object>} The whole reply
 * @throws {Error} When it failed, broke off or was late
 */
function readStream(response, { onText, timeout }) {
  let events = null;
  const stop = () => { events?.cancel().catch(() => {}); };

  async function read() {
    const { body } = await response;
    events = body.pipeThrough(new TextDecoderStream()).pipeThrough(new EventSourceParserStream()).getReader();

    // The texts of the first message, which is the one an answer is read from
    let message;
    const texts = new Map();

    for (;;) {
      const { done, value } = await events.read();

      if (done) {
        throw new Error('openai: the reply ended before it was whole');
      }

      const event = JSON.parse(value.data);

      if (ENDS.includes(event.type)) {
        return event.response;
      }

      if (event.type === 'response.failed' || event.type === 'error') {
        const { code, message: reason } = event.response?.error ?? event;
        throw new Error(`openai: the reply failed (${code || 'no code'}): ${reason || 'no reason given'}`);
      }

      if (event.type === 'response.output_text.delta' && event.output_index === (message ??= event.output_index)) {
        const at = event.content_index;

        texts.set(at, { type: 'output_text', text: `${texts.get(at)?.text ?? ''}${event.delta}` });
        onText(textOf([...texts.values()]));
      }
    }
  }

  return wholeInTime(read().finally(stop), { timeout, provider: 'openai', stop });
}

/**
 * The text of a message.
 * @param {Array} content - Its content, as the API answers it
 * @returns {string}
 */
function textOf(content) {
  return content
    .filter((c) => c.type === 'output_text')
    .map((c) => c.text.trim())
    .join('\n').trim();
}

module.exports = { readStream, textOf };
