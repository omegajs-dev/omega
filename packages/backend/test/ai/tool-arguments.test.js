/**
 * Test: a tool call's arguments are read whole or not at all (libraries/ai/tool-arguments.js)
 *
 * Arguments that cannot be read are an error naming the provider and the tool: a
 * tool that runs on `{}` because its call was cut off does the wrong thing without
 * a word. A call that has no arguments still answers `{}`.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { parseToolArguments } = require('../../dist/omega/libraries/ai/tool-arguments.js');
const OpenAI = require('../../dist/omega/libraries/ai/providers/openai.js');
const { CLAUDE_PROVIDERS, REPLY_TOKENS, askModel } = require('../lib/_model-server.js');

const CUT_OFF = '{"orderNumber":';

/** A turn that calls the one tool of these cases with this text as its arguments. */
const callWith = (args) => ({ toolCalls: [{ name: 'check_order', arguments: args }] });

describe('parseToolArguments', () => {
  test('an object, and the JSON text of one, each answer that object', () => {
    assert.deepStrictEqual(parseToolArguments({ orderNumber: '42' }, 'openai', 'check_order'), { orderNumber: '42' });
    assert.deepStrictEqual(parseToolArguments('{"orderNumber":"42"}', 'openai', 'check_order'), { orderNumber: '42' });
  });

  test('nothing at all, and blank text, answer an empty object', () => {
    for (const args of [undefined, null, '', ' \n ']) {
      assert.deepStrictEqual(parseToolArguments(args, 'openai', 'check_order'), {}, `given ${JSON.stringify(args)}`);
    }
  });

  test('text cut off midway throws, naming the provider and the tool and quoting no customer detail', () => {
    assert.throws(() => parseToolArguments('{"email":"jane@example.com","orderNumber":', 'claude-code', 'check_order'), (error) => {
      assert.match(error.message, /^claude-code: the arguments of the tool "check_order" cannot be read: /);
      assert.ok(!error.message.includes('jane@example.com'), 'the arguments stay out of the message');

      return true;
    });
  });

  test('a readable object with a sentence after it throws', () => {
    assert.throws(() => parseToolArguments('{"orderNumber":"42"} That is the order.', 'openai', 'check_order'), { message: /^openai: the arguments of the tool "check_order" cannot be read: / });
  });

  test('text that is JSON and no object throws saying so', () => {
    for (const args of ['[1]', 'null', '42']) {
      assert.throws(() => parseToolArguments(args, 'openai', 'check_order'), { message: 'openai: the arguments of the tool "check_order" cannot be read: they are not an object' }, `given ${args}`);
    }
  });
});

describe('Tool arguments through ai.request()', () => {
  test('openai: a call cut off midway fails the request after one try', async (t) => {
    const { answer, requests } = askModel(t, { provider: 'openai', turns: [callWith(CUT_OFF)] });

    await assert.rejects(answer, { message: /^openai: the arguments of the tool "check_order" cannot be read: / });
    assert.strictEqual(requests.length, 1);
  });

  test('openai: a call with empty arguments answers an empty object', async (t) => {
    const { answer } = askModel(t, { provider: 'openai', turns: [callWith('')] });

    assert.deepStrictEqual((await answer).toolCalls[0].arguments, {});
  });

  test('openai: with retries, the whole call that follows a cut-off one is answered, and both count on the provider', async (t) => {
    // A pass-through: it only keeps the provider the request ran on, whose own total is what is read
    const request = t.mock.method(OpenAI.prototype, 'request');
    const { answer, requests } = askModel(t, { provider: 'openai', retries: 2, turns: [callWith(CUT_OFF), callWith('{"orderNumber":"42"}')] });

    assert.deepStrictEqual((await answer).toolCalls[0].arguments, { orderNumber: '42' });
    assert.strictEqual(requests.length, 2);
    assert.strictEqual(request.mock.calls[0].this.tokens.total.count, 2 * (REPLY_TOKENS.input + REPLY_TOKENS.output));
  });

  test('openai: a cut-off call is no network failure, so retries on those alone do not ask again', async (t) => {
    const { answer, requests } = askModel(t, { provider: 'openai', retries: 2, retryTriggers: ['network'], turns: [callWith(CUT_OFF), callWith('{"orderNumber":"42"}')] });

    await assert.rejects(answer, { message: /^openai: the arguments of the tool "check_order" cannot be read: / });
    assert.strictEqual(requests.length, 1);
  });

  for (const provider of CLAUDE_PROVIDERS) {
    test(`${provider}: an earlier call the conversation holds unreadable fails the request, and nothing is sent`, async (t) => {
      const { answer, requests } = askModel(t, {
        provider,
        turns: ['It has shipped.'],
        messages: [
          { role: 'user', content: 'Where is order 42?' },
          { role: 'assistant', toolCalls: [{ id: 'call_0', name: 'check_order', arguments: CUT_OFF }] },
          { role: 'tool', toolCallId: 'call_0', content: '{"status":"shipped"}' },
        ],
      });

      await assert.rejects(answer, { message: new RegExp(`^${provider}: the arguments of the tool "check_order" cannot be read: `) });
      assert.strictEqual(requests.length, 0);
    });
  }
});
