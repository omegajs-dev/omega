/**
 * Test: deterministic AI test provider (libraries/ai/providers/test.js)
 *
 * The test provider is a first-class provider (the `test` payment-provider
 * precedent) that consumer suites drive with directives embedded in the last
 * user message. These tests exercise the full request() surface directly —
 * no network involved by design.
 */
const TestProvider = require('../../dist/omega/libraries/ai/providers/test.js');
const OpenAI = require('../../dist/omega/libraries/ai/providers/openai.js');
const assert = require('node:assert/strict');
const { describe, test, ownEnv } = require('@omega.js/backend/test');
const { bootOmega } = require('../lib/_boot-omega.js');
const { modelServer } = require('../lib/_model-server.js');
const { productionEnv } = require('../lib/_signal-env.js');
const { parseScript } = TestProvider._internals;

function makeProvider() {
  // No Omega instance — the provider falls back to isTesting(), which the test
  // lane's OMEGA_ENVIRONMENT=testing answers
  return new TestProvider({});
}

// Build a no-instance provider and run one plain request on an env naming the
// given environment, off the emulator. Returns the refusal, or null when it answered.
async function attemptUnder(environment) {
  const env = ownEnv({ OMEGA_ENVIRONMENT: environment, FUNCTIONS_EMULATOR: undefined });

  try {
    await makeProvider().request({ messages: [{ role: 'user', content: 'hello there' }], env });
    return null;
  } catch (error) {
    return error;
  }
}

describe('AI test provider (scripted sequences)', () => {
  // ─── The no-instance gate: the one environment decides ───
  test('no-instance-provider-runs-when-the-one-input-names-testing', async () => {
    const refusal = await attemptUnder('testing');

    assert.strictEqual(refusal, null, `OMEGA_ENVIRONMENT=testing allows the provider, got: ${refusal && refusal.message}`);
  });

  test('no-instance-provider-refuses-development-off-the-emulator', async () => {
    const refusal = await attemptUnder('development');

    assert.ok(refusal, 'development with no FUNCTIONS_EMULATOR refuses the provider');
    assert.match(refusal.message, /AI test provider is only available in development or testing environments/, `the refusal is the environment gate, got: ${refusal.message}`);
  });

  // ─── The unified door: the env is the test provider's alone ───
  test('ai-request-on-an-instance-judges-the-test-provider-by-its-env-and-hands-no-env-to-another', async (t) => {
    const instance = bootOmega(undefined, { env: productionEnv() });
    const messages = [{ role: 'user', content: 'hello there' }];
    const handed = [];

    // It answers the check that goes out ahead of a real provider
    modelServer(t, []);
    t.mock.method(OpenAI.prototype, 'request', async (options) => {
      handed.push('env' in options);
      return { content: 'answered' };
    });

    await assert.rejects(() => instance.ai.request({ provider: 'test', messages }), { message: /only available in development or testing environments/ }, 'a production instance refuses it, whatever this process is');

    await instance.ai.request({ provider: 'openai', messages });
    await instance.ai.request({ provider: 'openai', messages, env: productionEnv() });

    assert.deepStrictEqual(handed, [false, false], 'a real provider is handed no env, not even one the caller named');
  });

  // ─── Script parsing ───
  test('parse-script-orders-steps-and-strips-directives', async function () {
    const { steps, cleanText } = parseScript(
      'Check my order [[tool:check_order {"orderNumber":"1"}]] please [[reply:{"message":"done"}]]',
    );

    assert.strictEqual(steps.length, 2, 'two steps');
    assert.strictEqual(steps[0].type, 'tools', 'first step is a tool call');
    assert.strictEqual(steps[0].calls[0].name, 'check_order', 'tool name parsed');
    assert.deepStrictEqual(steps[0].calls[0].arguments, { orderNumber: '1' }, 'tool args parsed');
    assert.strictEqual(steps[1].type, 'reply', 'second step is the reply');
    assert.strictEqual(cleanText, 'Check my order  please', 'directives stripped from echo text');
  });

  test('parse-script-delay-attaches-to-next-step', async () => {
    const { steps } = parseScript('[[delay:50]][[tool:slow_tool]]');

    assert.strictEqual(steps.length, 1, 'one step');
    assert.strictEqual(steps[0].delay, 50, 'delay attached to the tool step');
  });

  // ─── Echo default ───
  test('echo-reply-without-directives', async () => {
    const provider = makeProvider();
    const result = await provider.request({
      messages: [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'hello there' },
      ],
    });

    assert.strictEqual(result.content, 'Echo: hello there', 'echoes the user message');
    assert.strictEqual(result.stopReason, 'end', 'final turn');
    assert.deepStrictEqual(result.toolCalls, [], 'no tool calls');
    assert.strictEqual(result.tokens.total.count > 0, true, 'tokens accounted');
  });

  test('echo-reply-json-mode-wraps-message', async () => {
    const provider = makeProvider();
    const result = await provider.request({
      response: 'json',
      messages: [{ role: 'user', content: 'hi' }],
    });

    assert.strictEqual(typeof result.content, 'object', 'parsed object');
    assert.strictEqual(result.content.message, 'Echo: hi', 'wrapped message');
  });

  // ─── Scripted reply ───
  test('scripted-json-reply', async () => {
    const provider = makeProvider();
    const result = await provider.request({
      response: 'json',
      messages: [
        { role: 'user', content: 'whatever [[reply:{"message":"Hi!","actions":[{"type":"reply","label":"More"}]}]]' },
      ],
    });

    assert.strictEqual(result.content.message, 'Hi!', 'scripted message');
    assert.strictEqual(result.content.actions[0].label, 'More', 'scripted actions');
    assert.strictEqual(result.stopReason, 'end', 'final turn');
  });

  test('scripted-plain-text-to-a-json-request-fails-as-a-real-provider-does', async () => {
    const request = makeProvider().request({
      response: 'json',
      messages: [{ role: 'user', content: '[[reply:your order has shipped]]' }],
    });

    await assert.rejects(request, { message: 'test sent no readable JSON: no object or array in it' });
  });

  test('scripted-tool-call-with-unreadable-arguments-fails-naming-the-provider-and-the-tool', async () => {
    const request = makeProvider().request({
      messages: [{ role: 'user', content: '[[tool:check_order {"orderNumber":]]' }],
    });

    await assert.rejects(request, { message: /^test: the arguments of the tool "check_order" cannot be read: / });
  });

  test('scripted-parallel-calls-with-unreadable-arguments-fail-naming-the-provider-and-the-tool', async () => {
    const request = makeProvider().request({
      messages: [{ role: 'user', content: '[[tools:[{"name":"list_orders","arguments":{}},{"name":"check_order","arguments":"{\\"orderNumber\\":"}]]]' }],
    });

    await assert.rejects(request, { message: /^test: the arguments of the tool "check_order" cannot be read: / });
  });

  test('scripted-parallel-calls-in-a-broken-list-fail-naming-the-provider', async () => {
    const request = makeProvider().request({
      messages: [{ role: 'user', content: '[[tools:[{"name":"check_order",]]]' }],
    });

    await assert.rejects(request, { message: /^test\b/ });
  });

  // ─── A reply heard while it is written ───
  test('scripted-reply-is-heard-word-by-word', async () => {
    const parts = [];

    const { content } = await makeProvider().request({
      messages: [{ role: 'user', content: '[[reply:One two three]]' }],
      onPart: (part) => parts.push(part),
    });

    assert.deepStrictEqual(parts, ['One', 'One two', 'One two three']);
    assert.strictEqual(content, 'One two three');
  });

  test('a-pace-puts-its-time-between-two-words-and-the-answer-comes-after-the-last', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
    const parts = [];
    let answered = null;
    const messages = [{ role: 'user', content: '[[pace:200]][[reply:One two three]]' }];

    const request = makeProvider().request({ messages, onPart: (part) => parts.push({ part, at: Date.now() }) })
      .then(({ content }) => { answered = { content, heard: parts.length }; });
    for (let steps = 0; steps < 20 && !answered; steps += 1) {
      await new Promise(setImmediate);
      t.mock.timers.tick(50);
    }
    await request;

    assert.deepStrictEqual(parts.map(({ part }) => part), ['One', 'One two', 'One two three']);
    assert.deepStrictEqual(parts.slice(1).map(({ at }, index) => at - parts[index].at), [200, 200]);
    assert.deepStrictEqual(answered, { content: 'One two three', heard: 3 });
  });

  test('a-pace-changes-nothing-where-nobody-listens', async () => {
    const { content } = await makeProvider().request({ messages: [{ role: 'user', content: '[[pace:30000]][[reply:One two three]]' }] });

    assert.strictEqual(content, 'One two three');
  });

  // ─── Tool loop sequence ───
  test('tool-then-reply-sequence-across-turns', async function () {
    const provider = makeProvider();
    const script = 'check it [[tool:check_order {"orderNumber":"42"}]] [[reply:{"message":"Order 42 shipped"}]]';

    // Turn 1: the provider emits the tool call
    const first = await provider.request({
      response: 'json',
      messages: [
        { role: 'system', content: 'sys' },
        { role: 'user', content: script },
      ],
    });

    assert.strictEqual(first.stopReason, 'tool_use', 'first turn requests the tool');
    assert.strictEqual(first.toolCalls.length, 1, 'one call');
    assert.strictEqual(first.toolCalls[0].name, 'check_order', 'tool name');
    assert.deepStrictEqual(first.toolCalls[0].arguments, { orderNumber: '42' }, 'tool args');

    // Turn 2: caller appended the ctx turn + tool result, so the provider
    // moves to the next step (the reply)
    const second = await provider.request({
      response: 'json',
      messages: [
        { role: 'system', content: 'sys' },
        { role: 'user', content: script },
        { role: 'assistant', toolCalls: first.toolCalls },
        { role: 'tool', toolCallId: first.toolCalls[0].id, content: '{"status":"shipped"}' },
      ],
    });

    assert.strictEqual(second.stopReason, 'end', 'second turn is final');
    assert.strictEqual(second.content.message, 'Order 42 shipped', 'scripted final reply');
  });

  test('parallel-tools-directive-emits-multiple-calls', async function () {
    const provider = makeProvider();
    const result = await provider.request({
      messages: [
        { role: 'user', content: '[[tools:[{"name":"a","arguments":{"x":1}},{"name":"b","arguments":{"y":2}}]]]' },
      ],
    });

    assert.strictEqual(result.stopReason, 'tool_use', 'tool turn');
    assert.strictEqual(result.toolCalls.length, 2, 'two parallel calls');
    assert.strictEqual(result.toolCalls[0].name, 'a', 'first call');
    assert.strictEqual(result.toolCalls[1].name, 'b', 'second call');
    assert.deepStrictEqual(result.toolCalls[1].arguments, { y: 2 }, 'second args');
  });

  // ─── Scripted error ───
  test('scripted-error-throws', async () => {
    const provider = makeProvider();
    let threw = false;

    try {
      await provider.request({
        messages: [{ role: 'user', content: '[[error:boom]]' }],
      });
    } catch (e) {
      threw = true;
      assert.strictEqual(e.message, 'boom', 'scripted error message');
    }

    assert.strictEqual(threw, true, 'throws the scripted error');
  });

  // ─── Script exhaustion ───
  test('exhausted-script-falls-back-to-echo', async function () {
    const provider = makeProvider();
    const script = 'hi [[tool:t1]]';

    const second = await provider.request({
      messages: [
        { role: 'user', content: script },
        { role: 'assistant', toolCalls: [{ id: 'c', name: 't1', arguments: {} }] },
        { role: 'tool', toolCallId: 'c', content: 'r' },
      ],
    });

    assert.strictEqual(second.stopReason, 'end', 'falls back to a final turn');
    assert.strictEqual(String(second.content).startsWith('Echo:'), true, 'echo fallback');
  });

  // ─── Path-based messages (@omega.js/backend prompt-template style) ───
  test('reply-directive-from-path-based-message-settings', async () => {
    // Routes idiomatically pass message: { path, settings }; the real
    // providers render the template, so directives arrive via settings values
    const provider = makeProvider();
    const result = await provider.request({
      response: 'json',
      message: {
        path: '/prompts/user.md',
        settings: {
          level: 'college',
          message: 'What is 2+2? [[reply:{"answer":"4"}]]',
        },
      },
    });

    assert.strictEqual(typeof result.content, 'object', 'parsed object');
    assert.strictEqual(result.content.answer, '4', 'directive extracted from settings values');
  });
});
