/**
 * Test: a request OpenAI declines is an error (libraries/ai/providers/openai.js)
 *
 * OpenAI answers a declined request with a refusal in place of text. Read as text it
 * is an empty answer, and as JSON a bad reply worth asking for again. It is neither:
 * the same request is declined each time, so the caller gets the reason at once. What
 * the Claude providers do is in claude-models.test.js.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const OpenAI = require('../../dist/omega/libraries/ai/providers/openai.js');
const { REPLY_TOKENS, askModel } = require('../lib/_model-server.js');

const REASON = "I'm sorry, but I can't help with that.";

describe('A request OpenAI declines', () => {
  for (const [named, response, answered] of [
    ['for text', undefined, 'It has shipped.'],
    ['for JSON', 'json', '{"status":"shipped"}'],
  ]) {
    test(`${named} fails with the model and OpenAI's reason, is not asked again, and its tokens count`, async (t) => {
      // A pass-through: it only keeps the provider the request ran on, whose own total is what is read
      const request = t.mock.method(OpenAI.prototype, 'request');
      const { answer, requests } = askModel(t, { provider: 'openai', model: 'gpt-5.4', response, retries: 2, turns: [{ refusal: REASON }, answered] });

      await assert.rejects(answer, { message: `openai: gpt-5.4 refused the request (reason: ${REASON})` });

      assert.strictEqual(requests.length, 1);
      assert.strictEqual(request.mock.calls[0].this.tokens.total.count, REPLY_TOKENS.input + REPLY_TOKENS.output);
    });
  }
});
