/**
 * Test: a reply that is heard while it is written (`onPart` of `ai.request()`), the same on
 * every real provider: a text grows from its first word, an answer in JSON is the object as far as
 * it is there, and the last part is the answer itself. What the request answers, and how it fails,
 * is what it does without `onPart`.
 *
 * Each case runs the real request over the stream the model's server sends (_model-server.js),
 * cut into chunks that end wherever they fall. The `test` provider's own is test-provider.test.js's.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { REAL_PROVIDERS, askModel } = require('../lib/_model-server.js');

const ANSWER = { steps: ['Take 3 from both sides.', 'Divide by 2.', 'Check it: 🐝'], hint: 'What is left?' };

// The answer as the model writes it, each piece ending inside a text, a list or a name
const PIECES = ['{"steps":["Take 3', ' from both sides.","Div', 'ide by 2.","Check', ' it: 🐝"],"hi', 'nt":"What is', ' left?"}'];
const FENCED = ['Here is how:\n\n```json\n', ...PIECES, '\n```\nGood luck!'];

/** One request whose parts are kept as they come: what it answered or how it failed, the parts, and what was sent. */
async function heard(t, provider, turn, options = {}) {
  const parts = [];
  const { answer, requests } = askModel(t, { provider, turns: [turn], onPart: (part) => parts.push(structuredClone(part)), ...options });
  const [{ value, reason }] = await Promise.allSettled([answer]);

  return { answer: value, error: reason?.message, parts, requests };
}

/** The same request with nobody listening. */
const unheard = (t, provider, turn, options) => heard(t, provider, turn, { ...options, onPart: undefined });

/** What a caller takes from an answer. */
const takenFrom = ({ content, tokens, toolCalls, stopReason }) => ({ content, tokens, toolCalls, stopReason });

for (const provider of REAL_PROVIDERS) {
  describe(`A reply heard while ${provider} writes it`, () => {
    test('is a text that grows from its first word, and its last part is the answer', async (t) => {
      const { answer, parts } = await heard(t, provider, 'Your order has shipped, and comes on Monday.');

      assert.ok(parts.length > 2, `it grows: ${JSON.stringify(parts)}`);
      parts.forEach((part, at) => {
        assert.ok(answer.content.startsWith(part), `"${part}" is the start of the answer`);
        assert.ok(at === 0 || part.length > parts[at - 1].length, 'each says more than the one before');
      });
      assert.strictEqual(parts.at(-1), answer.content);
      assert.strictEqual(answer.content, 'Your order has shipped, and comes on Monday.');
    });

    test('in JSON is the object as far as it is there: the first step stands before the third, and nothing is ever raw JSON', async (t) => {
      const { answer, parts } = await heard(t, provider, { pieces: PIECES }, { response: 'json' });

      const first = parts.find(({ steps }) => steps?.[0] === ANSWER.steps[0]);
      assert.ok(first && first.steps.length < 3, `step 1 is heard before step 3: ${JSON.stringify(parts)}`);
      assert.deepStrictEqual(parts.filter((part) => typeof part !== 'object'), []);
      assert.deepStrictEqual(parts.at(-1), ANSWER);
      assert.deepStrictEqual(answer.content, ANSWER);
    });

    test('in JSON with a sentence and a code fence around it has the same parts', async (t) => {
      const bare = await heard(t, provider, { pieces: PIECES }, { response: 'json' });
      const fenced = await heard(t, provider, { pieces: FENCED }, { response: 'json' });

      assert.ok(bare.parts.length > 2, 'the premise: it comes in parts');
      assert.deepStrictEqual(fenced.parts, bare.parts);
      assert.deepStrictEqual(fenced.answer.content, ANSWER);
    });

    test('in JSON that breaks off fails as it does with nobody listening, whatever parts were heard', async (t) => {
      const turn = { pieces: PIECES.slice(0, 3) };

      const { error, parts } = await heard(t, provider, turn, { response: 'json' });

      assert.ok(parts.length > 0, 'the premise: parts were heard');
      assert.ok(error?.startsWith(`${provider} sent no readable JSON: `), error);
      assert.strictEqual(error, (await unheard(t, provider, turn, { response: 'json' })).error);
    });

    for (const [named, turn, options] of [
      ['a text', 'It has shipped.', {}],
      ['JSON', { pieces: PIECES }, { response: 'json' }],
      ['a call of a tool', { text: 'I look it up.', toolCalls: [{ name: 'check_order', arguments: { orderNumber: '42' } }] }, {}],
      ['a text its tokens ran out for', { text: 'It has', isOutOfTokens: true }, {}],
    ]) {
      test(`that is ${named} answers the same with and without a listener`, async (t) => {
        const { answer, requests: [request] } = await heard(t, provider, turn, options);
        const alone = await unheard(t, provider, turn, options);

        assert.strictEqual(request.body.stream, true, 'the premise: a stream was asked for');
        assert.deepStrictEqual(takenFrom(answer), takenFrom(alone.answer));
      });
    }

    test('is asked for as a stream by a listener alone', async (t) => {
      const { requests } = await unheard(t, provider, 'It has shipped.');

      assert.ok(!requests[0].body.stream);
    });

    test('that stops half way fails once its time is over, naming the provider', async (t) => {
      const { error, parts } = await heard(t, provider, { text: 'Your order has shipped, and comes on Monday.', ends: 'silent' }, { timeout: 1000 });

      assert.ok(parts.length > 0, 'the premise: it began');
      assert.strictEqual(error, `${provider}: the reply was not whole after 1 seconds`);
    });

    test('that is declined after some text fails as a declined one does with nobody listening', async (t) => {
      const turn = { text: 'First you need', refusal: 'cyber' };

      const { error, parts } = await heard(t, provider, turn);

      assert.ok(parts.length > 0, 'the premise: some text came');
      assert.match(`${error}`, new RegExp(`^${provider}: \\S+ refused the request`));
      assert.strictEqual(error, (await unheard(t, provider, turn)).error);
    });
  });
}

describe('A stream of OpenAI\'s that never becomes whole', () => {
  test('fails when it ends with no last event', async (t) => {
    const { error } = await heard(t, 'openai', { text: 'It has shipped.', ends: 'cut' });

    assert.strictEqual(error, 'openai: the reply ended before it was whole');
  });

  test('fails when OpenAI says that it failed', async (t) => {
    const { answer, error, requests } = await heard(t, 'openai', { text: 'It has shipped.', ends: 'failed' });

    assert.strictEqual(answer, undefined);
    assert.ok(error, 'and says so');
    assert.strictEqual(requests.length, 1);
  });
});
