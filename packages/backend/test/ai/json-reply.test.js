/**
 * Test: a JSON reply reads the same on every AI provider
 *
 * A caller that asks for `response: 'json'` gets the object the model wrote,
 * whatever words stand around it, or an error naming the provider. It never gets
 * the raw text. Each case runs the real `ai.request()` on each real provider.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { REAL_PROVIDERS, askModel } = require('../lib/_model-server.js');
const { assertNoneHolds } = require('../lib/_request-lines.js');

const ORDER = { orderNumber: '42', status: 'shipped' };
const JSON_TEXT = '{"orderNumber":"42","status":"shipped"}';

for (const provider of REAL_PROVIDERS) {
  describe(`A JSON reply on ${provider}`, () => {
    for (const [named, text] of [
      ['a bare one', JSON_TEXT],
      ['one in code fences', `\`\`\`json\n${JSON_TEXT}\n\`\`\``],
      ['one with a sentence before it', `Here is the order:\n${JSON_TEXT}`],
      ['one with a sentence after it', `${JSON_TEXT}\nLet me know if you need more.`],
    ]) {
      test(`${named} is answered as the object`, async (t) => {
        const { answer } = askModel(t, { provider, response: 'json', turns: [text] });

        assert.deepStrictEqual((await answer).content, ORDER);
      });
    }

    test('one that holds no JSON fails the request, naming the provider, and no line repeats it', async (t) => {
      const reply = 'I cannot find that order.';
      const { answer, calls } = askModel(t, { provider, response: 'json', turns: [reply] });

      await assert.rejects(answer, { message: `${provider} sent no readable JSON: no object or array in it`, reply });
      assertNoneHolds(calls.map(({ line }) => line), [reply]);
    });

    test('a tool-call turn keeps its text as it came', async (t) => {
      // JSON on purpose: were the turn's text read, `content` would be an object
      const text = '{"status":"looking"}';
      const { answer } = askModel(t, { provider, response: 'json', turns: [{ text, toolCalls: [{ name: 'check_order', arguments: { orderNumber: '42' } }] }] });
      const { content, stopReason } = await answer;

      assert.strictEqual(stopReason, 'tool_use');
      assert.strictEqual(content, text);
    });
  });
}

describe('A JSON reply that is asked for again', () => {
  test('openai with retries answers the good reply that follows a bad one', async (t) => {
    const { answer, requests } = askModel(t, { provider: 'openai', response: 'json', retries: 2, turns: ['I cannot find that order.', JSON_TEXT] });

    assert.deepStrictEqual((await answer).content, ORDER);
    assert.strictEqual(requests.length, 2);
  });
});
