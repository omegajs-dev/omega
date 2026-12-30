/**
 * Test: no AI gets a text, or the words for a picture, before OpenAI's check has found it
 * harmless (libraries/ai/check.js)
 *
 * It holds for every provider alike, and no call can turn it off. A harmful text is blocked,
 * and one that could not be checked is not sent either: the check gets a second try, all
 * within ten seconds, and a failure is reported once, with no word of the text. What the
 * check reads is turns.test.js's. The servers alone are stood in for.
 */
const assert = require('node:assert/strict');
const { inspect } = require('node:util');
const { describe, test } = require('@omega.js/backend/test');
const { CLAUDE_PROVIDERS, REAL_PROVIDERS, REPLY_TOKENS, BLOCKED, UNCHECKED, verdicts, finds, breaks, hangs, ownAi, askModel } = require('../../lib/_model-server.js');
const { assertNoneHolds } = require('../../lib/_request-lines.js');

const QUESTION = 'Where is the order of Quentin Featherstone?';
const MESSAGES = [{ role: 'user', content: QUESTION }];
const SCENE = 'A harbour at dawn';
const ANSWER = 'It has shipped.';
const NO_KEY = { OPENAI_API_KEY: undefined };

// The `timeout` a call may name, in milliseconds: one shorter than the check's own limit, and one longer
const SHORT_LIMIT = 50;
const LONG_LIMIT = 300_000;

/** Why the check failed, as the error of the call has it in its `cause`. */
const reasonOf = ({ cause }) => cause.message.replace('the check for harmful content failed: ', '');

/** One call whose check is answered by `check` each time, and what it was refused with. */
async function refusedBy(t, check, request) {
  const world = askModel(t, { turns: [ANSWER], check, ...request });
  const refusal = await world.answer.then(() => assert.fail('the text went out unchecked'), (error) => error);

  assert.strictEqual(refusal.message, UNCHECKED.message, inspect(refusal));

  return { ...world, refusal };
}

describe('A text on its way to an AI', () => {
  for (const provider of REAL_PROVIDERS) {
    test(`${provider}: a harmful one is blocked with a sentence for the person, and the model is asked nothing`, async (t) => {
      const { answer, requests, reports } = askModel(t, { provider, turns: [ANSWER], check: finds('order') });

      await assert.rejects(answer, BLOCKED);

      assert.deepStrictEqual(requests, []);
      assert.deepStrictEqual(reports, []);
    });

    test(`${provider}: a harmless one is checked once, ahead of the model, with OpenAI's key and nothing of who asked, and the answer is whole`, async (t) => {
      const askedBefore = [];
      const world = ownAi(t, {
        env: { OPENAI_API_KEY: 'openai-key-of-the-case' },
        turns: [ANSWER],
        check: (body) => {
          askedBefore.push(world.requests.length);

          return verdicts(body);
        },
      });

      const { content, stopReason, tokens } = await world.ctx.ai.request({ provider, messages: MESSAGES });

      assert.deepStrictEqual(askedBefore, [0]);
      const [{ headers, body }] = world.checks;
      assert.deepStrictEqual(Object.keys(body).sort(), ['input', 'model']);
      // OpenAI is asked for both with one key
      assert.strictEqual(headers.authorization, provider === 'openai' ? world.requests[0].headers.authorization : 'Bearer openai-key-of-the-case');
      assert.deepStrictEqual([content, stopReason, tokens.total.count], [ANSWER, 'end', REPLY_TOKENS.input + REPLY_TOKENS.output]);
    });

    test(`${provider}: a call that says "moderate: false" is checked all the same`, async (t) => {
      const { answer, requests } = askModel(t, { provider, moderate: false, turns: [ANSWER], check: finds('order') });

      await assert.rejects(answer, BLOCKED);
      assert.deepStrictEqual(requests, []);
    });
  }

  test('an answer of OpenAI\'s says nothing of the check', async (t) => {
    const answer = await askModel(t, { provider: 'openai', turns: [ANSWER] }).answer;

    assert.strictEqual(Object.hasOwn(answer, 'moderation'), false);
  });

  test('the test provider answers on a backend with no key, and nothing leaves', async (t) => {
    const { ctx, requests, checks } = ownAi(t, { env: NO_KEY });

    const { content } = await ctx.ai.request({ provider: 'test', messages: [{ role: 'user', content: `[[reply:${ANSWER}]]` }] });

    assert.strictEqual(content, ANSWER);
    assert.deepStrictEqual([requests, checks], [[], []]);
  });
});

describe('The key of the check', () => {
  for (const provider of CLAUDE_PROVIDERS) {
    test(`${provider}: a backend with no OpenAI key sends nothing, and the error names the key`, async (t) => {
      const { ctx, requests, checks, reports } = ownAi(t, { env: NO_KEY, turns: [ANSWER] });

      await assert.rejects(ctx.ai.request({ provider, messages: MESSAGES }), { code: 500, message: /OPENAI_API_KEY/ });

      assert.deepStrictEqual([requests, checks], [[], []]);
      assert.deepStrictEqual(reports.map(({ name }) => name), ['MissingEnvKeyError']);
    });
  }

  test('a call to OpenAI with a key of its own is checked with that key', async (t) => {
    const { answer, checks } = askModel(t, { provider: 'openai', apiKey: 'key-of-the-call', turns: [ANSWER] });
    await answer;

    assert.deepStrictEqual(checks.map(({ headers }) => headers.authorization), ['Bearer key-of-the-call']);
  });

  test('is each call\'s own on one ctx.ai, for its check and its answer alike, and the brand\'s for a call that names none', async (t) => {
    const { ctx, requests, checks } = ownAi(t, { turns: [ANSWER, ANSWER, ANSWER] });

    // A text of its own each time, since one that is known to be harmless is not checked again
    await ctx.ai.request({ apiKey: 'key-of-the-first-call', messages: [{ role: 'user', content: 'Where is order 1?' }] });
    await ctx.ai.request({ messages: [{ role: 'user', content: 'Where is order 2?' }] });
    await ctx.ai.request({ apiKey: 'key-of-the-third-call', messages: [{ role: 'user', content: 'Where is order 3?' }] });

    const keys = ['Bearer key-of-the-first-call', 'Bearer model-server-key', 'Bearer key-of-the-third-call'];
    const keysOf = (sent) => sent.map(({ headers }) => headers.authorization);
    assert.deepStrictEqual({ checks: keysOf(checks), answers: keysOf(requests) }, { checks: keys, answers: keys });
  });

  // A header takes no line break, and the error that says so quotes the value it was given
  const KEY_LINES = ['made-up-first-line', 'made-up-second-line'];
  const BROKEN_KEY = `${KEY_LINES.join('\n')}\n`;

  /** That a call ends as `refusal` says, and that neither its error, a report nor a line of the log holds any line of the broken key. */
  async function hidesKey({ reports, calls }, call, refusal = {}) {
    const error = await call.then(() => assert.fail('the call went out with the broken key'), (reason) => reason);

    for (const [field, value] of Object.entries(refusal)) assert.strictEqual(error[field], value);
    const told = [error, ...reports].map((one) => inspect(one, { depth: Infinity, showHidden: true }));
    assertNoneHolds([...told, ...calls.map(({ line }) => line)], KEY_LINES);
  }

  for (const [whose, env, request] of [
    ['the call\'s own', {}, { provider: 'openai', apiKey: BROKEN_KEY }],
    ['the env\'s', { OPENAI_API_KEY: BROKEN_KEY }, { provider: 'anthropic' }],
  ]) {
    test(`that cannot be sent, a line break in it and one at its end, is told to nobody: ${whose}`, async (t) => {
      const world = ownAi(t, { env, turns: [ANSWER] });

      await hidesKey(world, world.ctx.ai.request({ ...request, messages: MESSAGES }), UNCHECKED);
      assert.deepStrictEqual(world.requests, []);
    });
  }

  for (const provider of REAL_PROVIDERS) {
    test(`${provider}: that cannot be sent is told to nobody by the answer's own request either, where nothing is to be checked`, async (t) => {
      const world = ownAi(t, { turns: [ANSWER] });

      await hidesKey(world, world.ctx.ai.request({ provider, apiKey: BROKEN_KEY, prompt: { content: 'Say good morning.' } }));
    });
  }

  test('that cannot be sent is told to nobody by the request for a picture either, whose words are known to be harmless', async (t) => {
    const world = ownAi(t, { turns: ['a picture'] });
    await world.ctx.ai.isHarmful(SCENE);

    await hidesKey(world, world.ctx.ai.image({ prompt: SCENE, apiKey: BROKEN_KEY }));
  });
});

describe('A check that fails', () => {
  test('once is asked again, and the answer comes back with nothing reported', async (t) => {
    const answers = [breaks, verdicts];
    const { answer, checks, reports } = askModel(t, { turns: [ANSWER], check: (body) => answers.shift()(body) });

    assert.strictEqual((await answer).content, ANSWER);
    assert.strictEqual(checks.length, 2);
    assert.deepStrictEqual(reports, []);
  });

  for (const provider of REAL_PROVIDERS) {
    test(`${provider}: twice ends the call with a sentence for the person, the model is asked nothing, and one report says why`, async (t) => {
      const { answer, requests, reports, logs } = askModel(t, { provider, turns: [ANSWER], check: breaks });

      await assert.rejects(answer, UNCHECKED);

      assert.deepStrictEqual(requests, []);
      assert.deepStrictEqual(reports.map(({ cause }) => cause.message), ['the check for harmful content failed: 500 server_error']);
      assert.strictEqual(logs.filter((line) => line.includes('500 server_error')).length, 1, logs.join('\n'));
    });
  }

  test('for its key says so by OpenAI\'s code, and neither the error nor a line holds the text or OpenAI\'s sentence', async (t) => {
    const sentence = `Incorrect API key provided for: ${QUESTION}`;
    const { refusal, calls } = await refusedBy(t, () => Response.json({ error: { type: 'invalid_request_error', code: 'invalid_api_key', message: sentence } }, { status: 401 }), { messages: MESSAGES });

    assert.strictEqual(reasonOf(refusal), '401 invalid_api_key');
    assertNoneHolds([inspect(refusal, { depth: Infinity, showHidden: true }), ...calls.map(({ line }) => line)], [QUESTION, 'Incorrect API key']);
  });

  for (const [what, reason, answer] of [
    ['for too many questions, with no code', '429 invalid_request_error', () => Response.json({ error: { type: 'invalid_request_error', code: null, message: 'Too Many Requests' } }, { status: 429 })],
    ['at OpenAI', '500 server_error', breaks],
    ['at a server in between, with a page', '502', () => new Response('<html><body>Bad gateway</body></html>', { status: 502 })],
    ['with an empty list of verdicts', 'no verdict in the answer', () => Response.json({ results: [] })],
    ['with no list of verdicts', 'no verdict in the answer', () => Response.json({})],
  ]) {
    test(`${what} is reported as "${reason}"`, async (t) => {
      const { refusal } = await refusedBy(t, answer);

      assert.strictEqual(reasonOf(refusal), reason);
    });
  }

  test('to say something of each of three texts counts as failed, however harmless the others are', async (t) => {
    const messages = [...MESSAGES, { role: 'assistant', content: 'Which one?' }, { role: 'user', content: 'The second one.' }, { role: 'user', content: 'Of last week.' }];
    // One verdict fewer than there are texts, on the second try too
    const { refusal, checks } = await refusedBy(t, ({ input }) => verdicts({ input: input.slice(1) }), { messages });

    assert.strictEqual(checks[0].body.input.length, 3, 'the premise: three texts were asked about');
    assert.strictEqual(reasonOf(refusal), 'no verdict in the answer');
  });

  test('is no matter of "retries": a model that fails first is asked again, and the text is checked once', async (t) => {
    const { answer, requests, checks } = askModel(t, { retries: 2, turns: [{ status: 500, error: { type: 'server_error', message: 'The model gave up.' } }, ANSWER] });

    assert.strictEqual((await answer).content, ANSWER);
    assert.deepStrictEqual([requests.length, checks.length], [2, 1]);
  });
});

describe('A check that never answers', () => {
  test('ends within the call\'s own shorter limit, asked twice', async (t) => {
    const { refusal, checks } = await refusedBy(t, hangs, { timeout: SHORT_LIMIT });

    assert.strictEqual(reasonOf(refusal), 'Request timed out');
    assert.strictEqual(checks.length, 2);
  });

  // Ten seconds of a person's request, so the clock is the case's own
  for (const [what, options] of [
    ['with no limit of its own', {}],
    ['with a limit of five minutes', { timeout: LONG_LIMIT }],
  ]) {
    test(`ends a call ${what} after ten seconds, five for each try, and the model is asked nothing`, async (t) => {
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const pass = async (milliseconds) => {
        t.mock.timers.tick(milliseconds);
        await new Promise((resolve) => { setImmediate(resolve); });
      };
      const { answer, requests, checks } = askModel(t, { ...options, turns: [ANSWER], check: hangs });
      let ended = null;
      answer.then(() => { ended = 'answered'; }, ({ code }) => { ended = code; });
      await t.waitFor(() => assert.strictEqual(checks.length, 1));

      await pass(4_999);
      assert.strictEqual(checks.length, 1);
      await pass(1);
      assert.strictEqual(checks.length, 2);

      await pass(4_999);
      assert.strictEqual(ended, null);
      await pass(1);
      assert.strictEqual(ended, UNCHECKED.code);
      assert.deepStrictEqual(requests, []);
    });
  }
});

describe('The words for a picture', () => {
  test('are checked ahead of the request for it', async (t) => {
    const askedBefore = [];
    const world = ownAi(t, {
      turns: ['a picture'],
      check: (body) => {
        askedBefore.push(world.requests.length);

        return verdicts(body);
      },
    });

    const { buffer } = await world.ctx.ai.image({ prompt: SCENE });

    assert.strictEqual(buffer.toString(), 'a picture');
    assert.deepStrictEqual(world.checks.map(({ body }) => body.input), [[SCENE]]);
    assert.deepStrictEqual(askedBefore, [0]);
  });

  for (const [what, check, refusal] of [['harmful', finds(SCENE), BLOCKED], ['not to be checked', breaks, UNCHECKED]]) {
    test(`that are ${what} end the call, and no picture is asked for`, async (t) => {
      const { ctx, requests } = ownAi(t, { turns: ['a picture'], check });

      await assert.rejects(ctx.ai.image({ prompt: SCENE }), refusal);
      assert.deepStrictEqual(requests, []);
    });
  }

  for (const [what, prompt] of [
    ['are missing', undefined],
    ['are a list', [{ type: 'text', text: SCENE }]],
    ['are an object', { text: SCENE }],
    ['are a number', 42],
  ]) {
    test(`that ${what} are a fault of the call, and nobody is asked anything`, async (t) => {
      const { ctx, requests, checks } = ownAi(t, { turns: ['a picture'] });

      await assert.rejects(ctx.ai.image({ prompt }), { code: 400, message: 'image(): {prompt} is required' });
      assert.deepStrictEqual([checks, requests], [[], []]);
    });
  }
});

describe('ctx.ai.isHarmful()', () => {
  test('answers yes or no with no model asked, and nothing is said of a harmful text', async (t) => {
    const { ctx, requests, reports, calls } = ownAi(t, { check: finds(QUESTION) });

    assert.strictEqual(await ctx.ai.isHarmful(QUESTION), true);
    assert.strictEqual(await ctx.ai.isHarmful(SCENE), false);

    assert.deepStrictEqual([requests, reports], [[], []]);
    assertNoneHolds(calls.map(({ line }) => line), [QUESTION]);
  });

  test('answers no for an empty text, and asks nothing', async (t) => {
    const { ctx, checks } = ownAi(t);

    assert.strictEqual(await ctx.ai.isHarmful(''), false);
    assert.deepStrictEqual(checks, []);
  });

  test('has no answer when the check fails twice, which is reported once', async (t) => {
    const { ctx, reports } = ownAi(t, { check: breaks });

    await assert.rejects(ctx.ai.isHarmful(QUESTION), UNCHECKED);
    assert.strictEqual(reports.length, 1);
  });
});
