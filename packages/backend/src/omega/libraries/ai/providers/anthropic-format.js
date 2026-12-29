/**
 * Shared pure formatting helpers for the two Claude providers (anthropic,
 * claude-code). Both hit the same Claude Messages API and differ only in auth.
 *
 * Consecutive `tool` turns merge into ONE user turn: the Messages API requires all
 * results for an assistant turn in a single following user message. The message
 * conventions: docs/backend/ai-library.md.
 */
const { parseJsonReply } = require('@omega.js/devkit/parse-json-reply');
const { wholeInTime } = require('../parts.js');
const { normalizePrompt } = require('../prompt.js');
const { parseToolArguments } = require('../tool-arguments.js');

const DEFAULT_MAX_TOKENS = 2048;
const DEFAULT_TEMPERATURE = 0.7;

// The milliseconds a call may take, the SDK's own default. Each client is built with it:
// given none, the SDK refuses a `max_tokens` over MAX_UNSTREAMED_TOKENS before it sends.
const DEFAULT_TIMEOUT = 600000;

// What a model that thinks gets on top of the caller's limit, which is sized for the
// answer alone, and the most the SDK counts on an unstreamed call to finish in its default
const THINKING_ROOM = 8000;
const MAX_UNSTREAMED_TOKENS = 21333;

/**
 * Map normalized function-tool definitions to Anthropic tool definitions.
 *
 * Accepts entries shaped { name, description, parameters } (optionally with
 * type: 'function'). Provider-specific hosted tools (any other `type`, e.g.
 * OpenAI's { type: 'web_search' }) have no Anthropic equivalent — throw with a
 * clear message instead of silently dropping them.
 *
 * @param {Array} list - options.tools.list
 * @returns {Array<{name, description, input_schema}>}
 */
function buildToolDefs(list) {
  if (!Array.isArray(list) || !list.length) {
    return [];
  }

  return list.map((tool) => {
    if (!tool || !tool.name || (tool.type && tool.type !== 'function')) {
      throw new Error(`Anthropic tools must be function tools ({ name, description, parameters }) — got ${JSON.stringify(tool && (tool.type || tool.name) || tool)}`);
    }

    return {
      name: tool.name,
      description: tool.description || '',
      input_schema: tool.parameters || { type: 'object', properties: {} },
    };
  });
}

/**
 * Map the unified tools.choice value to Anthropic's tool_choice.
 *
 * 'auto' → { type: 'auto' }, 'required' → { type: 'any' },
 * 'none' → { type: 'none' }, { name } → { type: 'tool', name }
 */
function buildToolChoice(choice) {
  if (!choice) {
    return undefined;
  }

  if (choice === 'auto') {
    return { type: 'auto' };
  }

  if (choice === 'required') {
    return { type: 'any' };
  }

  if (choice === 'none') {
    return { type: 'none' };
  }

  if (typeof choice === 'object' && choice.name) {
    return { type: 'tool', name: choice.name };
  }

  return undefined;
}

/**
 * Build Anthropic { system, messages } from the unified option shape.
 *
 * Accepts either:
 *   - options.messages: unified turns (see module header)
 *   - options.prompt (object OR multi-role array form) + options.message.content
 *
 * `provider` is the calling provider's name, for the error an unreadable tool call throws.
 */
function buildMessages(options, provider) {
  if (!Array.isArray(options.messages) || !options.messages.length) {
    return buildFromPrompt(options);
  }

  // System: collect system + developer turns (Anthropic has no developer role —
  // fold it into the system prompt, preserving order)
  const system = options.messages
    .filter((m) => m.role === 'system' || m.role === 'developer')
    .map((m) => stringifyContent(m.content))
    .filter(Boolean)
    .join('\n\n');

  const messages = [];

  for (const m of options.messages) {
    if (m.role === 'system' || m.role === 'developer') {
      continue;
    }

    // Tool result turn → tool_result block; merge into the previous user turn
    // if that turn is already a tool-result carrier (consecutive results)
    if (m.role === 'tool') {
      const block = {
        type: 'tool_result',
        tool_use_id: m.toolCallId,
        content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content || ''),
      };

      const last = messages[messages.length - 1];

      if (last && last.role === 'user' && Array.isArray(last.content) && last.content.every((c) => c.type === 'tool_result')) {
        last.content.push(block);
      } else {
        messages.push({ role: 'user', content: [block] });
      }

      continue;
    }

    // Raw Anthropic block arrays pass through untouched (callers may replay
    // raw.content from a prior response verbatim)
    if (Array.isArray(m.content) && m.content.some((c) => c && typeof c === 'object' && c.type)) {
      messages.push({ role: m.role, content: m.content });
      continue;
    }

    // Assistant turn with tool calls → text block (if any) + tool_use blocks
    if (m.role === 'assistant' && Array.isArray(m.toolCalls) && m.toolCalls.length) {
      const content = [];
      const text = stringifyContent(m.content || '');

      if (text) {
        content.push({ type: 'text', text });
      }

      for (const call of m.toolCalls) {
        content.push({
          type: 'tool_use',
          id: call.id,
          name: call.name,
          input: parseToolArguments(call.arguments, provider, call.name),
        });
      }

      messages.push({ role: 'assistant', content });
      continue;
    }

    // Plain text turn
    messages.push({ role: m.role, content: stringifyContent(m.content) });
  }

  return { system, messages };
}

/**
 * Build { system, messages } from the prompt/message form.
 *
 * Each segment's text is sent as it comes: normalizeOptions() has read its file and
 * filled its placeholders. The array form keeps every segment, and the object form is
 * the single implicit 'system' segment. system + developer segments become the
 * system prompt (Anthropic has no developer role); user + assistant segments
 * become turns ahead of the user message.
 */
function buildFromPrompt(options) {
  const segments = normalizePrompt(options.prompt);

  const system = segments
    .filter((s) => s.role === 'system' || s.role === 'developer')
    .map((s) => s.content)
    .filter(Boolean)
    .join('\n\n');

  const messages = [];

  for (const segment of segments) {
    if (segment.role === 'user' || segment.role === 'assistant') {
      pushTextTurn(messages, segment.role, segment.content);
    }
  }

  const message = stringifyContent(options.message?.content || '');

  // An empty message still gets its turn when nothing else carries the
  // conversation — the Messages API requires at least one
  if (message || !messages.length) {
    pushTextTurn(messages, 'user', message);
  }

  return { system, messages };
}

// The Messages API rejects consecutive same-role turns, so text destined for
// one that is already open joins it instead of opening a second
function pushTextTurn(messages, role, content) {
  const last = messages[messages.length - 1];

  if (last && last.role === role && typeof last.content === 'string') {
    last.content = [last.content, content].filter(Boolean).join('\n\n');
    return;
  }

  messages.push({ role: role, content: content });
}

/**
 * Extract normalized tool calls from a response's content blocks.
 *
 * @param {Array} content - raw.content from the Messages API
 * @returns {Array<{id, name, arguments}>} arguments is the parsed input object
 */
function extractToolCalls(content) {
  return (content || [])
    .filter((c) => c.type === 'tool_use')
    .map((c) => ({ id: c.id, name: c.name, arguments: c.input || {} }));
}

/**
 * Map Anthropic stop_reason to the normalized stopReason.
 */
function mapStopReason(stopReason) {
  if (stopReason === 'tool_use') {
    return 'tool_use';
  }

  if (stopReason === 'max_tokens') {
    return 'max_tokens';
  }

  return 'end';
}

function stringifyContent(content) {
  if (!content) {
    return '';
  }

  if (typeof content === 'string') {
    return content;
  }

  // OpenAI sometimes uses [{ type: 'input_text', text: '...' }] — flatten to string
  if (Array.isArray(content)) {
    return content
      .filter((c) => c.type === 'input_text' || c.type === 'text')
      .map((c) => c.text || '')
      .join('\n');
  }

  return String(content);
}

/**
 * The Messages API body of a call, for either Claude provider: only what its model takes.
 *
 * @param {object} options - The unified request options.
 * @param {object} model - The model's entry, from resolveModel().
 * @param {string} provider - The calling provider's name.
 * @returns {object} The body the SDK sends.
 */
function buildRequestBody(options, model, provider) {
  const { system, messages } = buildMessages(options, provider);
  const maxTokens = options.maxTokens || DEFAULT_MAX_TOKENS;
  const body = {
    model: model.name,
    max_tokens: model.features.thinking ? withThinkingRoom(maxTokens) : maxTokens,
    messages,
  };

  // Claude takes no JSON flag: the system prompt asks for it
  const systemText = options.response === 'json' ? `${system}\n\n${jsonInstruction(options.schema)}`.trim() : system;

  if (systemText) {
    body.system = systemText;
  }

  if (model.features.temperature) {
    body.temperature = options.temperature === undefined ? DEFAULT_TEMPERATURE : options.temperature;
  }

  // Normalized function tools only ({ name, description, parameters }): a
  // provider-specific hosted tool throws in buildToolDefs
  const tools = buildToolDefs(options.tools?.list);

  if (tools.length) {
    body.tools = tools;

    const toolChoice = buildToolChoice(options.tools.choice);

    if (toolChoice) {
      body.tool_choice = toolChoice;
    }
  }

  return body;
}

// The room stops at the cap, and a caller's own higher number is sent as written
function withThinkingRoom(maxTokens) {
  return Math.max(maxTokens, Math.min(maxTokens + THINKING_ROOM, MAX_UNSTREAMED_TOKENS));
}

function jsonInstruction(schema) {
  const instruction = 'You MUST respond with valid JSON only. No prose, no markdown fences, no explanation, just the JSON object.';

  return schema ? `${instruction}\n\nThe JSON must conform to this schema:\n${JSON.stringify(schema)}` : instruction;
}

/**
 * Send a call, for either Claude provider: as a stream when somebody hears the reply grow.
 *
 * @param {object} client - The provider's own SDK client.
 * @param {object} body - The Messages API body.
 * @param {object} options - `{ onText, timeout }`: hears the text so far, and how long the reply may take.
 * @param {string} provider - The calling provider's name, for the errors.
 * @returns {Promise<object>} The whole reply, the same either way.
 */
async function sendMessage(client, body, { onText, timeout }, provider) {
  if (!onText) {
    return client.messages.create(body);
  }

  const stream = client.messages.stream(body);
  stream.on('text', () => onText(textOf(stream.currentMessage.content)));

  return wholeInTime(stream.finalMessage(), { timeout, provider, stop: () => stream.abort() });
}

// The text of a reply, whole or not
function textOf(content) {
  return content
    .filter((c) => c.type === 'text')
    .map((c) => c.text.trim())
    .join('\n')
    .trim();
}

/**
 * A Messages API reply in the unified shape, the token report aside.
 *
 * @param {object} raw - The reply.
 * @param {object} request - `{ model, response }`: the model's name, and the caller's `options.response`.
 * @param {string} provider - The calling provider's name, for the errors.
 * @returns {{ output: Array, content: *, raw: object, toolCalls: Array, stopReason: string }}
 * @throws {Error} When the model declined the request, or a JSON reply cannot be read.
 */
function readReply(raw, { model, response }, provider) {
  // A declined request answers with nothing, which would read as an empty answer
  if (raw.stop_reason === 'refusal') {
    throw new Error(`${provider}: ${model} refused the request (category: ${raw.stop_details?.category || 'none given'})`);
  }

  const output = raw.content || [];
  const text = textOf(output);
  const toolCalls = extractToolCalls(output);

  return {
    output,
    // JSON is never parsed on a tool-call turn, where empty or partial text is the
    // normal intermediate state (the caller continues the loop)
    content: response === 'json' && !toolCalls.length ? parseJsonReply(text, provider) : text,
    raw,
    toolCalls,
    stopReason: mapStopReason(raw.stop_reason),
  };
}

module.exports = {
  DEFAULT_TIMEOUT,
  buildToolDefs,
  buildToolChoice,
  buildMessages,
  buildRequestBody,
  sendMessage,
  readReply,
  extractToolCalls,
  mapStopReason,
  stringifyContent,
};
