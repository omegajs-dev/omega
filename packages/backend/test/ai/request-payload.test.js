/**
 * Test: AI request payload shape (libraries/ai/providers/openai.js)
 *
 * `options.prompt`, in its object form or its array form, becomes OpenAI's
 * `input: [...]` array, through the `normalizeOptions()` hop `ai.request()` makes first.
 *
 * The same prompt forms must reach the two Claude providers (anthropic, claude-code)
 * through their shared `anthropic-format.buildMessages`, so that side is asserted too.
 * Those are pure helpers called directly. What a model is sent, a second try included,
 * is read off the real `ai.request()`.
 */
const path = require('path');
const jetpack = require('fs-jetpack');
const OpenAI = require('../../dist/omega/libraries/ai/providers/openai.js');
const format = require('../../dist/omega/libraries/ai/providers/anthropic-format.js');
const AI = require('../../dist/omega/libraries/ai/index.js');
const assert = require('node:assert/strict');
const { describe, test, mkTmp } = require('@omega.js/backend/test');
const { ownOmega, ownContext } = require('../lib/_own-omega.js');
const { REAL_PROVIDERS, askModel, modelServer } = require('../lib/_model-server.js');
const { normalizePrompt, formatHistory, VALID_PROMPT_ROLES } = OpenAI._internals;
const { normalizeOptions, SYSTEM_PROMPT_INJECTIONS } = AI._internals;

function noopLog() {}

const FIXTURES_DIR = mkTmp('omega-ai-prompt-');
const HOUSE_STYLE_PATH = path.join(FIXTURES_DIR, 'house-style.md');
const OPERATOR_PATH = path.join(FIXTURES_DIR, 'operator.md');

// The runner has no before/after hooks (module contract: tests[] + cleanup),
// so each test that reads from disk seeds the fixtures itself (idempotent).
function ensureFixtures() {
  jetpack.write(HOUSE_STYLE_PATH, 'House style for {brand}.');
  jetpack.write(OPERATOR_PATH, 'Operator config.');
}

function baseOptions(overrides = {}) {
  return {
    dedupeConsecutiveRoles: true,
    history: { messages: [], limit: 5 },
    message: { attachments: [] },
    ...overrides,
  };
}

describe('AI request payload shape (system/developer/user roles)', () => {
  // ─── normalizePrompt ───
  test('normalize-undefined-returns-empty-array', async () => {
    assert.deepStrictEqual(normalizePrompt(undefined), [], 'undefined → []');
  });

  test('normalize-null-returns-empty-array', async () => {
    assert.deepStrictEqual(normalizePrompt(null), [], 'null → []');
  });

  test('normalize-empty-object-returns-empty-array', async () => {
    assert.deepStrictEqual(normalizePrompt({}), [], 'empty object → []');
  });

  test('normalize-legacy-object-form-wraps-as-system-segment', async () => {
    const result = normalizePrompt({ path: '/tmp/example.md', settings: { foo: 'bar' } });

    assert.strictEqual(result.length, 1, 'one segment');
    assert.strictEqual(result[0].role, 'system', 'legacy object defaults to system role');
    assert.strictEqual(result[0].path, '/tmp/example.md', 'path preserved');
    assert.deepStrictEqual(result[0].settings, { foo: 'bar' }, 'settings preserved');
  });

  test('normalize-legacy-object-with-content-only', async () => {
    const result = normalizePrompt({ content: 'inline prompt text' });

    assert.strictEqual(result.length, 1, 'one segment');
    assert.strictEqual(result[0].role, 'system', 'defaults to system');
    assert.strictEqual(result[0].content, 'inline prompt text', 'content preserved');
    assert.strictEqual(result[0].path, '', 'no path');
  });

  test('normalize-array-form-preserves-roles-and-order', async () => {
    const result = normalizePrompt([
      { role: 'system',    content: 'platform rules' },
      { role: 'developer', content: 'operator config' },
    ]);

    assert.strictEqual(result.length, 2, 'two segments');
    assert.strictEqual(result[0].role, 'system', 'first is system');
    assert.strictEqual(result[0].content, 'platform rules', 'first content');
    assert.strictEqual(result[1].role, 'developer', 'second is developer');
    assert.strictEqual(result[1].content, 'operator config', 'second content');
  });

  test('normalize-array-segment-without-role-defaults-to-system', async () => {
    const result = normalizePrompt([
      { content: 'rule 1' },
      { role: 'developer', content: 'rule 2' },
    ]);

    assert.strictEqual(result[0].role, 'system', 'missing role → system');
    assert.strictEqual(result[1].role, 'developer', 'explicit role preserved');
  });

  test('normalize-array-with-invalid-role-throws', async () => {
    let threw = false;
    try {
      normalizePrompt([{ role: 'admin', content: 'bad' }]);
    } catch (e) {
      threw = true;
      assert.strictEqual(String(e.message).includes('Invalid prompt role'), true, 'error mentions Invalid prompt role');
    }
    assert.strictEqual(threw, true, 'should throw on invalid role');
  });

  test('normalize-valid-roles-set-matches-openai-model-spec', async () => {
    const expected = ['system', 'developer', 'user', 'assistant'];
    const actual = [...VALID_PROMPT_ROLES].sort();

    assert.deepStrictEqual(actual, expected.sort(), 'valid roles per OpenAI Model Spec');
  });

  test('normalize-all-valid-roles-accepted', async () => {
    const segments = ['system', 'developer', 'user', 'assistant'].map((role) => ({
      role,
      content: `content for ${role}`,
    }));

    const result = normalizePrompt(segments);

    assert.strictEqual(result.length, 4, 'all four segments accepted');
    result.forEach((segment, i) => {
      assert.strictEqual(segment.role, segments[i].role, `segment ${i} role preserved`);
    });
  });

  // ─── formatHistory → OpenAI Responses API payload shape ───
  test('format-single-system-prompt-emits-system-then-user', async () => {
    const promptSegments = normalizePrompt({ content: 'You are a helpful ctx.' });
    const formatted = formatHistory(baseOptions(), promptSegments, 'Hello!', noopLog);

    assert.strictEqual(formatted.length, 2, 'two messages: system + user');
    assert.strictEqual(formatted[0].role, 'system', 'first message is system');
    assert.strictEqual(formatted[0].content[0].type, 'input_text', 'system uses input_text');
    assert.strictEqual(formatted[0].content[0].text, 'You are a helpful ctx.', 'system text');
    assert.strictEqual(formatted[1].role, 'user', 'second message is user');
    assert.strictEqual(formatted[1].content[0].text, 'Hello!', 'user text');
  });

  test('format-system-plus-developer-emits-three-messages-in-order', async () => {
    const promptSegments = normalizePrompt([
      { role: 'system',    content: 'Platform rules go here.' },
      { role: 'developer', content: 'Operator config goes here.' },
    ]);
    const formatted = formatHistory(baseOptions(), promptSegments, 'Customer email body.', noopLog);

    assert.strictEqual(formatted.length, 3, 'three messages');
    assert.strictEqual(formatted[0].role, 'system', 'order: system');
    assert.strictEqual(formatted[1].role, 'developer', 'order: developer');
    assert.strictEqual(formatted[2].role, 'user', 'order: user');
    assert.strictEqual(formatted[0].content[0].text, 'Platform rules go here.', 'system content');
    assert.strictEqual(formatted[1].content[0].text, 'Operator config goes here.', 'developer content');
    assert.strictEqual(formatted[2].content[0].text, 'Customer email body.', 'user content');
  });

  test('format-empty-prompt-array-emits-only-user-message', async () => {
    const formatted = formatHistory(baseOptions(), [], 'Just a user message.', noopLog);

    assert.strictEqual(formatted.length, 1, 'only the user message');
    assert.strictEqual(formatted[0].role, 'user', 'role: user');
    assert.strictEqual(formatted[0].content[0].text, 'Just a user message.', 'text preserved');
  });

  test('format-interleaves-prompt-history-and-new-user-message', async () => {
    const promptSegments = normalizePrompt([
      { role: 'system',    content: 'system rules' },
      { role: 'developer', content: 'developer rules' },
    ]);
    const options = baseOptions({
      history: {
        messages: [
          { role: 'user',      content: 'first user msg' },
          { role: 'assistant', content: 'first ai reply' },
        ],
        limit: 5,
      },
    });
    const formatted = formatHistory(options, promptSegments, 'second user msg', noopLog);

    const roleSequence = formatted.map((m) => m.role);
    assert.deepStrictEqual(roleSequence, ['system', 'developer', 'user', 'assistant', 'user'], 'prompts → history → new user message');
  });

  test('format-ctx-history-uses-output_text-type', async () => {
    const options = baseOptions({
      history: {
        messages: [{ role: 'assistant', content: 'previous reply' }],
        limit: 5,
      },
    });
    const formatted = formatHistory(options, [], 'new message', noopLog);

    const assistantMsg = formatted.find((m) => m.role === 'assistant');
    assert.strictEqual(assistantMsg.content[0].type, 'output_text', 'ctx uses output_text');
  });

  test('format-respects-history-limit', async () => {
    const options = baseOptions({
      history: {
        messages: [
          { role: 'user',      content: 'msg 1' },
          { role: 'assistant', content: 'msg 2' },
          { role: 'user',      content: 'msg 3' },
          { role: 'assistant', content: 'msg 4' },
          { role: 'user',      content: 'msg 5' },
          { role: 'assistant', content: 'msg 6' },
        ],
        limit: 2,
      },
    });
    const formatted = formatHistory(options, normalizePrompt({ content: 'sys' }), 'now', noopLog);

    // Expected: 1 system + 2 history + 1 user = 4 messages
    assert.strictEqual(formatted.length, 4, 'system + 2 history + new user');
    assert.strictEqual(formatted[1].content[0].text, 'msg 5', 'second-to-last history kept');
    assert.strictEqual(formatted[2].content[0].text, 'msg 6', 'last history kept');
    assert.strictEqual(formatted[3].content[0].text, 'now', 'new user message appended');
  });

  test('format-dedupes-trailing-user-history-when-flag-set', async () => {
    const options = baseOptions({
      dedupeConsecutiveRoles: true,
      history: {
        messages: [
          { role: 'assistant', content: 'reply' },
          { role: 'user',      content: 'should be dropped' },
        ],
        limit: 5,
      },
    });
    const formatted = formatHistory(options, [], 'real new message', noopLog);

    // history's trailing 'user' is dropped, then the real new message is appended
    assert.strictEqual(formatted.length, 2, 'ctx + new user only');
    assert.strictEqual(formatted[0].role, 'assistant', 'kept ctx');
    assert.strictEqual(formatted[1].role, 'user', 'new user');
    assert.strictEqual(formatted[1].content[0].text, 'real new message', 'new user content');
  });

  test('format-strips-and-trims-content', async () => {
    const promptSegments = normalizePrompt({ content: '  padded system content  \n' });
    const formatted = formatHistory(baseOptions(), promptSegments, '  padded user content  ', noopLog);

    assert.strictEqual(formatted[0].content[0].text, 'padded system content', 'system trimmed');
    assert.strictEqual(formatted[1].content[0].text, 'padded user content', 'user trimmed');
  });

  // ─── normalizeOptions: every prompt form collapses to the one shape ───
  test('normalize-options-array-prompt-becomes-resolved-segments', async () => {
    ensureFixtures();

    const out = normalizeOptions({
      prompt: [
        { role: 'system',    path: HOUSE_STYLE_PATH, settings: { brand: 'OMEGA Playground' } },
        { role: 'developer', content: 'operator config' },
      ],
      message: { content: 'hello' },
    });

    assert.strictEqual(Array.isArray(out.prompt), true, 'the internal shape is a segment array');
    assert.strictEqual(out.prompt.length, 3, 'rules segment + the two caller segments');
    assert.strictEqual(out.prompt[0].role, 'system', 'rules ride as a leading system segment');
    assert.strictEqual(out.prompt[0].content.includes(SYSTEM_PROMPT_INJECTIONS[0]), true, 'rules content');
    assert.strictEqual(out.prompt[1].content, 'House style for OMEGA Playground.', 'caller segment file read and templated here');
    assert.strictEqual(out.prompt[1].path, undefined, 'the path is consumed at the one load point');
    assert.strictEqual(out.prompt[2].role, 'developer', 'caller segment role preserved');
    assert.strictEqual(out.prompt[2].content, 'operator config', 'caller segment content preserved');
    assert.strictEqual(out.prompt.content, undefined, 'segments NOT collapsed into a content-only object');
  });

  test('normalize-options-array-prompt-resolves-prompt-files', async () => {
    ensureFixtures();

    const out = normalizeOptions({
      prompt: [
        { role: 'system',    path: HOUSE_STYLE_PATH, settings: { brand: 'OMEGA Playground' } },
        { role: 'developer', path: OPERATOR_PATH },
      ],
    });

    assert.strictEqual(out.prompt.length, 3, 'rules + both file-backed segments');
    assert.strictEqual(out.prompt[0].content.includes(SYSTEM_PROMPT_INJECTIONS[0]), true, 'rules segment leads');
    assert.strictEqual(out.prompt[1].content, 'House style for OMEGA Playground.', 'system prompt file read and templated');
    assert.strictEqual(out.prompt[2].role, 'developer', 'developer role preserved through loading');
    assert.strictEqual(out.prompt[2].content, 'Operator config.', 'developer prompt file read');
  });

  test('normalize-options-missing-prompt-file-throws', async () => {
    assert.throws(
      () => normalizeOptions({ prompt: [{ role: 'system', path: path.join(FIXTURES_DIR, 'nope.md') }] }),
      /options\.prompt\[0\].*nope\.md/,
      'the error names the input and the missing file',
    );
  });

  test('normalize-options-array-prompt-with-messages-fails-loudly', async () => {
    let threw = false;

    try {
      normalizeOptions({
        prompt: [{ role: 'system', path: HOUSE_STYLE_PATH }],
        messages: [
          { role: 'system', content: 'caller system turn' },
          { role: 'user',   content: 'hello' },
        ],
      });
    } catch (e) {
      threw = true;
      assert.strictEqual(String(e.message).includes('messages'), true, 'error names the conflicting form');
    }

    assert.strictEqual(threw, true, 'the array prompt and messages[] cannot combine');
  });

  test('normalize-options-messages-system-turn-keeps-caller-content', async () => {
    const out = normalizeOptions({
      messages: [
        { role: 'system', content: 'caller system turn' },
        { role: 'user',   content: 'hello' },
      ],
    });

    assert.strictEqual(out.messages[0].role, 'system', 'system turn stays first');
    assert.strictEqual(out.messages[0].content.includes(SYSTEM_PROMPT_INJECTIONS[0]), true, 'rules prepended');
    assert.strictEqual(out.messages[0].content.includes('caller system turn'), true, 'caller system content survives');
    assert.strictEqual(out.message.content, 'hello', 'last user turn becomes the message');
  });

  test('normalize-options-object-prompt-becomes-resolved-segments', async () => {
    ensureFixtures();

    const out = normalizeOptions({
      prompt: { path: HOUSE_STYLE_PATH, settings: { brand: 'OMEGA Playground' } },
      message: { content: 'hello' },
    });

    assert.strictEqual(Array.isArray(out.prompt), true, 'the object form collapses into the same segment array');
    assert.strictEqual(out.prompt.length, 2, 'rules segment + the caller segment');
    assert.strictEqual(out.prompt[0].content.includes(SYSTEM_PROMPT_INJECTIONS[0]), true, 'rules lead');
    assert.strictEqual(out.prompt[1].role, 'system', 'the object form is one implicit system segment');
    assert.strictEqual(out.prompt[1].content, 'House style for OMEGA Playground.', 'prompt file read and templated here');
  });

  test('normalize-options-string-prompt-content-keeps-caller-text', async () => {
    const out = normalizeOptions({
      prompt: { content: 'You are a helpful assistant.' },
      message: { content: 'hello' },
    });

    assert.strictEqual(out.prompt[0].content.includes(SYSTEM_PROMPT_INJECTIONS[0]), true, 'rules prepended');
    assert.strictEqual(out.prompt[1].content, 'You are a helpful assistant.', 'caller text preserved');
  });

  test('normalize-options-path-and-content-together-throws', async () => {
    ensureFixtures();

    const cases = [
      {
        label: 'options.prompt',
        options: { prompt: { path: HOUSE_STYLE_PATH, content: 'inline system text' } },
      },
      {
        label: 'options.message',
        options: { message: { path: OPERATOR_PATH, content: 'inline user text' } },
      },
    ];

    for (const testCase of cases) {
      let threw = false;

      try {
        normalizeOptions(testCase.options);
      } catch (e) {
        threw = true;
        assert.strictEqual(String(e.message).includes(testCase.label), true, `error names ${testCase.label}`);
        assert.strictEqual(String(e.message).includes('path'), true, 'error names the path');
        assert.strictEqual(String(e.message).includes('content'), true, 'error names the content');
      }

      assert.strictEqual(threw, true, `${testCase.label} with both a path and a content fails loudly`);
    }
  });

  test('normalize-options-object-prompt-with-messages-system-turn-throws', async () => {
    let threw = false;

    try {
      normalizeOptions({
        prompt: { content: 'prompt system text' },
        messages: [
          { role: 'system', content: 'caller system turn' },
          { role: 'user',   content: 'hello' },
        ],
      });
    } catch (e) {
      threw = true;
      assert.strictEqual(String(e.message).includes('options.prompt'), true, 'error names the prompt');
      assert.strictEqual(String(e.message).includes('system-role turn'), true, 'error names the competing system turn');
    }

    assert.strictEqual(threw, true, 'two system prompts in one call fail loudly');
  });

  test('normalize-options-message-path-loads-once-for-every-format', async () => {
    ensureFixtures();

    const out = normalizeOptions({
      prompt: { content: 'You are terse.' },
      message: { path: OPERATOR_PATH },
    });

    // Every format is handed the finished text, and reads no file of its own
    const openaiPayload = formatHistory(
      baseOptions({ message: { ...out.message, attachments: [] } }),
      out.prompt,
      out.message.content,
      noopLog,
    );
    const openaiUserText = openaiPayload[openaiPayload.length - 1].content[0].text;

    // Both Claude providers (anthropic, claude-code) share buildMessages
    const { messages } = format.buildMessages(out);
    const claudeUserText = messages[messages.length - 1].content;

    assert.strictEqual(openaiUserText, 'Operator config.', 'the message file reaches the OpenAI payload');
    assert.strictEqual(claudeUserText, openaiUserText, 'the Claude formats carry the same file text');
  });

  // ─── anthropic-format: the same prompt forms reach the Claude providers ───
  test('anthropic-format-array-prompt-carries-rules-and-caller-segments', async () => {
    ensureFixtures();

    const out = normalizeOptions({
      prompt: [
        { role: 'system',    path: HOUSE_STYLE_PATH, settings: { brand: 'OMEGA Playground' } },
        { role: 'developer', content: 'operator config' },
      ],
      message: { content: 'hello' },
    });
    const { system, messages } = format.buildMessages(out);

    assert.strictEqual(system.includes(SYSTEM_PROMPT_INJECTIONS[0]), true, 'first universal rule reaches Claude');
    assert.strictEqual(system.includes(SYSTEM_PROMPT_INJECTIONS[1]), true, 'second universal rule reaches Claude');
    assert.strictEqual(system.includes('House style for OMEGA Playground.'), true, 'prompt-file segment loaded and templated');
    assert.strictEqual(system.includes('operator config'), true, 'developer segment folded into the system prompt');
    assert.deepStrictEqual(messages, [{ role: 'user', content: 'hello' }], 'the message is the only turn');
  });

  test('anthropic-format-object-prompt-path-is-loaded', async () => {
    ensureFixtures();

    const out = normalizeOptions({
      prompt: { path: HOUSE_STYLE_PATH, settings: { brand: 'OMEGA Playground' } },
      message: { content: 'hello' },
    });
    const { system } = format.buildMessages(out);

    // The object form is loaded at the ONE normalize point, so the file text
    // and the universal rules both reach Claude: nothing competes for the
    // `content` slot inside a provider
    assert.strictEqual(system.includes(SYSTEM_PROMPT_INJECTIONS[0]), true, 'first universal rule survives the object form');
    assert.strictEqual(system.includes(SYSTEM_PROMPT_INJECTIONS[1]), true, 'second universal rule survives the object form');
    assert.strictEqual(system.includes('House style for OMEGA Playground.'), true, 'object-form prompt file loaded and templated');
  });

  test('anthropic-format-array-prompt-user-segment-joins-the-user-turn', async () => {
    const { system, messages } = format.buildMessages({
      prompt: [
        { role: 'system', content: 'platform rules' },
        { role: 'user',   content: 'seed question' },
      ],
      message: { content: 'real question' },
    });

    assert.strictEqual(system, 'platform rules', 'only system/developer segments feed the system prompt');
    assert.deepStrictEqual(messages, [{ role: 'user', content: 'seed question\n\nreal question' }], 'consecutive user content rides ONE turn (the Messages API rejects repeats)');
  });
});

/** Every text of a request's body in order, one empty line between two, on whichever provider it was sent. */
function textIn({ input, system, messages }) {
  const texts = input
    ? input.flatMap(({ content }) => content.map(({ text }) => text))
    : [system, ...messages.map(({ content }) => content)];

  return texts.join('\n\n');
}

describe('A user\'s text is never read as a template', () => {
  // A student's code, with a name of the settings, a name of the template's and one every JavaScript object has
  const CODE = 'print(f"{message}") `{level}` {constructor}';
  const settings = { level: 'beginner', message: CODE };
  const RULES = SYSTEM_PROMPT_INJECTIONS.join('\n');

  for (const provider of REAL_PROVIDERS) {
    test(`${provider}: it is sent to the letter from the prompt, from the message and by itself, and the template around it is filled`, async (t) => {
      const file = path.join(mkTmp('omega-ai-user-text-'), 'tutor.md');
      jetpack.write(file, 'You tutor a {level}, who wrote: {message}');
      const requests = modelServer(t, ['It prints.', 'It prints.']);
      const { ai } = ownContext(ownOmega()).ctx;

      await ai.request({ provider, prompt: { path: file, settings }, message: { content: 'Explain to a {level}: {message}', settings } });
      await ai.request({ provider, message: { content: CODE } });

      assert.deepStrictEqual(requests.map(({ body }) => textIn(body)), [
        `${RULES}\n\nYou tutor a beginner, who wrote: ${CODE}\n\nExplain to a beginner: ${CODE}`,
        `${RULES}\n\n${CODE}`,
      ]);
    });
  }

  test('a prompt segment with no settings is no template either, and goes out as written', async (t) => {
    const { answer, requests } = askModel(t, { provider: 'openai', prompt: [{ role: 'system', content: CODE }], message: { content: 'Explain it.' }, turns: ['It prints.'] });
    await answer;

    assert.strictEqual(textIn(requests[0].body), `${RULES}\n\n${CODE}\n\nExplain it.`);
  });
});

describe('A request OpenAI fails', () => {
  const DOWN = { status: 500, error: { type: 'server_error', message: 'The server had an error while processing your request.' } };
  const PICTURE = 'data:image/png;base64,iVBORw0KGgo=';

  for (const [named, options] of [
    ['a message', { message: { content: 'hello' } }],
    ['a message with an attachment', { message: { content: 'hello', attachments: [{ type: 'image', content: PICTURE }] } }],
    ['a conversation', { messages: [{ role: 'user', content: 'hello' }] }],
  ]) {
    test(`${named} is sent again exactly as it was`, async (t) => {
      const { answer, requests } = askModel(t, { provider: 'openai', retries: 2, turns: [DOWN, 'Hello to you.'], ...options });

      assert.strictEqual((await answer).content, 'Hello to you.');
      assert.strictEqual(requests.length, 2);
      assert.deepStrictEqual(requests[1].body, requests[0].body);
    });
  }

  test('one it calls invalid is not sent again, and fails with its own words and the code 400', async (t) => {
    const message = 'Invalid value: \'picture\'. Supported values are: \'input_text\'.';
    const { answer, requests } = askModel(t, {
      provider: 'openai',
      message: { content: 'hello' },
      retries: 2,
      turns: [{ status: 400, error: { type: 'invalid_request_error', message } }],
    });

    await assert.rejects(answer, { message, code: 400 });
    assert.strictEqual(requests.length, 1);
  });
});
