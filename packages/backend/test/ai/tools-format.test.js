/**
 * Test: cross-provider AI tools formatting (libraries/ai)
 *
 * Verifies the unified tools interface added for agentic tool loops:
 *   - anthropic-format.js — tool defs, tool choice, unified-message → Claude
 *     Messages API mapping (tool_use / tool_result blocks), stop reasons
 *   - openai.js formatMessages/normalizeToolEntry/normalizeToolChoice — the
 *     direct-messages path and Responses API tool envelopes
 *   - ai/index.js normalizeOptions — structured conversations are NOT
 *     string-flattened; system injections still apply
 *
 * All pure helpers — no network, no ctx.
 */
const format = require('../../dist/omega/libraries/ai/providers/anthropic-format.js');
const OpenAI = require('../../dist/omega/libraries/ai/providers/openai.js');
const AI = require('../../dist/omega/libraries/ai/index.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

const { formatMessages, normalizeToolEntry, normalizeToolChoice } = OpenAI._internals;
const { normalizeOptions, isStructuredMessages, SYSTEM_PROMPT_INJECTIONS } = AI._internals;

function noopLog() {}

const SAMPLE_TOOL = {
  name: 'check_order',
  description: 'Look up an order',
  parameters: { type: 'object', properties: { orderNumber: { type: 'string' } }, required: ['orderNumber'] },
};

describe('AI cross-provider tools formatting', () => {
  // ─── anthropic-format: tool definitions ───
  test('anthropic-tool-defs-map-parameters-to-input-schema', async () => {
    const defs = format.buildToolDefs([SAMPLE_TOOL]);

    assert.strictEqual(defs.length, 1, 'one def');
    assert.strictEqual(defs[0].name, 'check_order', 'name preserved');
    assert.strictEqual(defs[0].description, 'Look up an order', 'description preserved');
    assert.deepStrictEqual(defs[0].input_schema, SAMPLE_TOOL.parameters, 'parameters → input_schema');
  });

  test('anthropic-tool-defs-accept-explicit-function-type', async () => {
    const defs = format.buildToolDefs([{ ...SAMPLE_TOOL, type: 'function' }]);

    assert.strictEqual(defs[0].name, 'check_order', 'function-typed entry accepted');
  });

  test('anthropic-tool-defs-reject-hosted-tools', async () => {
    let threw = false;

    try {
      format.buildToolDefs([{ type: 'web_search' }]);
    } catch (e) {
      threw = true;
    }

    assert.strictEqual(threw, true, 'hosted tool types throw on Anthropic');
  });

  test('anthropic-tool-defs-empty-list-returns-empty', async () => {
    assert.deepStrictEqual(format.buildToolDefs(undefined), [], 'undefined → []');
    assert.deepStrictEqual(format.buildToolDefs([]), [], '[] → []');
  });

  // ─── anthropic-format: tool choice ───
  test('anthropic-tool-choice-mapping', async () => {
    assert.deepStrictEqual(format.buildToolChoice('auto'), { type: 'auto' }, 'auto');
    assert.deepStrictEqual(format.buildToolChoice('required'), { type: 'any' }, 'required → any');
    assert.deepStrictEqual(format.buildToolChoice('none'), { type: 'none' }, 'none');
    assert.deepStrictEqual(format.buildToolChoice({ name: 'check_order' }), { type: 'tool', name: 'check_order' }, 'specific tool');
    assert.strictEqual(format.buildToolChoice(undefined), undefined, 'undefined passes through');
  });

  // ─── anthropic-format: message building ───
  test('anthropic-messages-ctx-toolcalls-become-tool-use-blocks', async function () {
    const { system, messages } = format.buildMessages({
      messages: [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'check my order 123' },
        { role: 'assistant', content: 'Let me check.', toolCalls: [{ id: 'call_1', name: 'check_order', arguments: { orderNumber: '123' } }] },
      ],
    });

    assert.strictEqual(system, 'sys', 'system extracted');
    assert.strictEqual(messages.length, 2, 'user + ctx');

    const assistantTurn = messages[1];
    assert.strictEqual(assistantTurn.role, 'assistant', 'ctx role');
    assert.strictEqual(assistantTurn.content[0].type, 'text', 'text block first');
    assert.strictEqual(assistantTurn.content[0].text, 'Let me check.', 'text content');
    assert.strictEqual(assistantTurn.content[1].type, 'tool_use', 'tool_use block');
    assert.strictEqual(assistantTurn.content[1].id, 'call_1', 'call id');
    assert.deepStrictEqual(assistantTurn.content[1].input, { orderNumber: '123' }, 'arguments → input');
  });

  test('anthropic-messages-consecutive-tool-results-merge-into-one-user-turn', async function () {
    const { messages } = format.buildMessages({
      messages: [
        { role: 'user', content: 'hi' },
        { role: 'assistant', toolCalls: [
          { id: 'call_1', name: 'a', arguments: {} },
          { id: 'call_2', name: 'b', arguments: {} },
        ] },
        { role: 'tool', toolCallId: 'call_1', content: 'result A' },
        { role: 'tool', toolCallId: 'call_2', content: 'result B' },
      ],
    });

    assert.strictEqual(messages.length, 3, 'user + ctx + ONE merged tool-result user turn');

    const resultTurn = messages[2];
    assert.strictEqual(resultTurn.role, 'user', 'tool results ride a user turn');
    assert.strictEqual(resultTurn.content.length, 2, 'both results in one turn');
    assert.strictEqual(resultTurn.content[0].type, 'tool_result', 'tool_result block');
    assert.strictEqual(resultTurn.content[0].tool_use_id, 'call_1', 'first result id');
    assert.strictEqual(resultTurn.content[1].tool_use_id, 'call_2', 'second result id');
  });

  test('anthropic-messages-developer-role-folds-into-system', async () => {
    const { system, messages } = format.buildMessages({
      messages: [
        { role: 'system', content: 'platform' },
        { role: 'developer', content: 'operator' },
        { role: 'user', content: 'hi' },
      ],
    });

    assert.strictEqual(system, 'platform\n\noperator', 'developer folded into system');
    assert.strictEqual(messages.length, 1, 'only the user turn remains');
  });

  test('anthropic-messages-raw-block-arrays-pass-through', async () => {
    const rawBlocks = [{ type: 'text', text: 'hello' }, { type: 'tool_use', id: 'x', name: 't', input: {} }];
    const { messages } = format.buildMessages({
      messages: [
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: rawBlocks },
      ],
    });

    assert.deepStrictEqual(messages[1].content, rawBlocks, 'raw blocks untouched');
  });

  test('anthropic-messages-legacy-prompt-message-form-unchanged', async () => {
    const { system, messages } = format.buildMessages({
      prompt: { content: 'sys prompt' },
      message: { content: 'user msg' },
    });

    assert.strictEqual(system, 'sys prompt', 'system from prompt');
    assert.deepStrictEqual(messages, [{ role: 'user', content: 'user msg' }], 'single user turn');
  });

  // ─── anthropic-format: response extraction ───
  test('anthropic-extract-tool-calls-and-stop-reasons', async function () {
    const calls = format.extractToolCalls([
      { type: 'text', text: 'thinking...' },
      { type: 'tool_use', id: 'call_9', name: 'check_order', input: { orderNumber: '9' } },
    ]);

    assert.strictEqual(calls.length, 1, 'one call');
    assert.deepStrictEqual(calls[0], { id: 'call_9', name: 'check_order', arguments: { orderNumber: '9' } }, 'normalized shape');

    assert.strictEqual(format.mapStopReason('tool_use'), 'tool_use', 'tool_use');
    assert.strictEqual(format.mapStopReason('max_tokens'), 'max_tokens', 'max_tokens');
    assert.strictEqual(format.mapStopReason('end_turn'), 'end', 'end_turn → end');
    assert.strictEqual(format.mapStopReason('stop_sequence'), 'end', 'stop_sequence → end');
  });

  // ─── openai: direct-messages path ───
  test('openai-format-messages-maps-toolcalls-to-function-call-items', async function () {
    const input = formatMessages([
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'check order 123' },
      { role: 'assistant', content: 'Checking.', toolCalls: [{ id: 'call_1', name: 'check_order', arguments: { orderNumber: '123' } }] },
      { role: 'tool', toolCallId: 'call_1', content: '{"status":"shipped"}' },
    ], noopLog);

    assert.strictEqual(input.length, 5, 'system + user + ctx text + function_call + function_call_output');
    assert.strictEqual(input[0].role, 'system', 'system turn');
    assert.strictEqual(input[1].role, 'user', 'user turn');
    assert.strictEqual(input[2].role, 'assistant', 'ctx text turn');
    assert.strictEqual(input[2].content[0].type, 'output_text', 'ctx uses output_text');

    const callItem = input[3];
    assert.strictEqual(callItem.type, 'function_call', 'function_call item');
    assert.strictEqual(callItem.call_id, 'call_1', 'call id');
    assert.strictEqual(callItem.name, 'check_order', 'name');
    assert.strictEqual(callItem.arguments, JSON.stringify({ orderNumber: '123' }), 'arguments stringified');

    const outputItem = input[4];
    assert.strictEqual(outputItem.type, 'function_call_output', 'function_call_output item');
    assert.strictEqual(outputItem.call_id, 'call_1', 'output call id');
    assert.strictEqual(outputItem.output, '{"status":"shipped"}', 'output string');
  });

  test('openai-format-messages-toolcall-turn-without-text-emits-no-message-item', async function () {
    const input = formatMessages([
      { role: 'user', content: 'hi' },
      { role: 'assistant', toolCalls: [{ id: 'c1', name: 't', arguments: {} }] },
    ], noopLog);

    assert.strictEqual(input.length, 2, 'user + function_call only');
    assert.strictEqual(input[1].type, 'function_call', 'no empty ctx message item');
  });

  // ─── openai: tool envelopes ───
  test('openai-tool-entry-normalization', async () => {
    const normalized = normalizeToolEntry(SAMPLE_TOOL);

    assert.strictEqual(normalized.type, 'function', 'function envelope added');
    assert.strictEqual(normalized.name, 'check_order', 'name preserved');
    assert.deepStrictEqual(normalized.parameters, SAMPLE_TOOL.parameters, 'parameters preserved');

    const hosted = normalizeToolEntry({ type: 'web_search' });
    assert.deepStrictEqual(hosted, { type: 'web_search' }, 'hosted tools pass verbatim');
  });

  test('openai-tool-choice-normalization', async () => {
    assert.strictEqual(normalizeToolChoice('auto'), 'auto', 'auto passes');
    assert.strictEqual(normalizeToolChoice('required'), 'required', 'required passes');
    assert.strictEqual(normalizeToolChoice('none'), 'none', 'none passes');
    assert.deepStrictEqual(normalizeToolChoice({ name: 'check_order' }), { type: 'function', name: 'check_order' }, 'specific tool');
  });

  // ─── index.js: normalizeOptions on structured conversations ───
  test('structured-detection', async () => {
    assert.strictEqual(isStructuredMessages([{ role: 'user', content: 'hi' }]), false, 'plain text is not structured');
    assert.strictEqual(isStructuredMessages([{ role: 'tool', toolCallId: 'x', content: 'r' }]), true, 'tool turn is structured');
    assert.strictEqual(isStructuredMessages([{ role: 'assistant', toolCalls: [{ id: 'x', name: 't' }] }]), true, 'toolCalls turn is structured');
    assert.strictEqual(isStructuredMessages([{ role: 'assistant', content: [{ type: 'tool_use', id: 'x' }] }]), true, 'raw tool_use blocks are structured');
  });

  test('normalize-options-structured-keeps-turns-and-injects-system-rules', async function () {
    const messages = [
      { role: 'system', content: 'agent instructions' },
      { role: 'user', content: 'check order 1' },
      { role: 'assistant', toolCalls: [{ id: 'c1', name: 'check_order', arguments: {} }] },
      { role: 'tool', toolCallId: 'c1', content: 'shipped' },
    ];
    const out = normalizeOptions({ messages });

    assert.strictEqual(out.messages.length, 4, 'no turns added or dropped');
    assert.strictEqual(out.messages[0].content.includes(SYSTEM_PROMPT_INJECTIONS[0]), true, 'system rules injected into the system turn');
    assert.strictEqual(out.messages[0].content.includes('agent instructions'), true, 'original system content preserved');
    assert.deepStrictEqual(out.messages[2], messages[2], 'toolCalls turn untouched');
    assert.deepStrictEqual(out.messages[3], messages[3], 'tool result turn untouched');
    assert.strictEqual(out.prompt, undefined, 'prompt NOT synthesized in structured mode');
  });

  test('normalize-options-structured-without-system-prepends-rules-turn', async () => {
    const out = normalizeOptions({
      messages: [
        { role: 'user', content: 'hi' },
        { role: 'tool', toolCallId: 'c1', content: 'r' },
      ],
    });

    assert.strictEqual(out.messages.length, 3, 'rules turn prepended');
    assert.strictEqual(out.messages[0].role, 'system', 'first turn is system');
    assert.strictEqual(out.messages[0].content.includes(SYSTEM_PROMPT_INJECTIONS[1]), true, 'rules content');
  });

  test('normalize-options-legacy-plain-messages-unchanged-behavior', async () => {
    const out = normalizeOptions({
      messages: [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'hello' },
      ],
    });

    assert.strictEqual(typeof out.prompt?.content, 'string', 'prompt synthesized for legacy mode');
    assert.strictEqual(out.prompt.content.includes('sys'), true, 'prompt carries system content');
    assert.strictEqual(out.message?.content, 'hello', 'message carries last user turn');
  });

  test('normalize-options-structured-systomega-content-as-array-injects-rules', async function () {
    const messages = [
      {
        role: 'system',
        content: [
          { type: 'text', text: 'existing instruction' },
          { type: 'image', source: { type: 'url', url: 'https://example.com/img.png' } },
        ],
      },
      { role: 'user', content: 'check order 1' },
      { role: 'assistant', toolCalls: [{ id: 'c1', name: 'check_order', arguments: {} }] },
      { role: 'tool', toolCallId: 'c1', content: 'shipped' },
    ];
    const out = normalizeOptions({ messages });

    assert.strictEqual(out.messages.length, 4, 'no turns added or dropped');
    assert.strictEqual(Array.isArray(out.messages[0].content), true, 'system content stays as array');
    assert.strictEqual(out.messages[0].content[0].type, 'text', 'rules prepended as text block');
    assert.strictEqual(out.messages[0].content[0].text.includes(SYSTEM_PROMPT_INJECTIONS[0]), true, 'system rules injected into prepended text block');
    assert.strictEqual(out.messages[0].content[1].type, 'text', 'original text block preserved');
    assert.strictEqual(out.messages[0].content[1].text, 'existing instruction', 'original text content intact');
    assert.strictEqual(out.messages[0].content[2].type, 'image', 'original image block preserved');
    assert.deepStrictEqual(out.messages[2], messages[2], 'toolCalls turn untouched');
    assert.deepStrictEqual(out.messages[3], messages[3], 'tool result turn untouched');
  });
});
