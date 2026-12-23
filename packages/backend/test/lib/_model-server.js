/**
 * The AI model's server, stood in for at `globalThis.fetch`, the call every real
 * provider's request ends in: a real model costs money and answers differently each
 * time. The rest is real, from `ai.request()` to the provider's own reading of the
 * reply. It answers a model's address alone and throws on any other, so no call
 * leaves the machine. `_`-prefixed: a helper, never a suite.
 */
const { applyEnv } = require('@omega.js/backend/test');
const { ownOmega, ownContext } = require('./_own-omega.js');

// The key each provider asks for, in the process of each suite that loads this file: the Claude ones read it there
applyEnv({ OPENAI_API_KEY: 'model-server-key', ANTHROPIC_API_KEY: 'model-server-key', CLAUDE_CODE_OAUTH_TOKEN: 'model-server-token' });

/** The providers that ask Claude, and every provider that asks a real model. */
const CLAUDE_PROVIDERS = ['anthropic', 'claude-code'];
const REAL_PROVIDERS = ['openai', ...CLAUDE_PROVIDERS];

/** The tokens a reply reports, unless its turn names its own. */
const REPLY_TOKENS = { input: 5, output: 7 };

/**
 * A turn as OpenAI's Responses API sends it: a call's arguments are text, an object given as its JSON, and
 * `refusal` is the sentence it declined with.
 */
function openaiReply({ text, toolCalls = [], tokens = REPLY_TOKENS, refusal }) {
  const parts = [
    ...(text === undefined ? [] : [{ type: 'output_text', text }]),
    ...(refusal === undefined ? [] : [{ type: 'refusal', refusal }]),
  ];

  return {
    id: 'resp_1',
    status: 'completed',
    output: [
      ...(parts.length ? [{ type: 'message', role: 'assistant', content: parts }] : []),
      ...toolCalls.map((call, index) => ({
        type: 'function_call',
        id: `fc_${index}`,
        call_id: `call_${index}`,
        name: call.name,
        arguments: typeof call.arguments === 'string' ? call.arguments : JSON.stringify(call.arguments),
      })),
    ],
    usage: {
      input_tokens: tokens.input,
      output_tokens: tokens.output,
      input_tokens_details: { cached_tokens: 0 },
      output_tokens_details: { reasoning_tokens: 0 },
    },
  };
}

/** A turn as Claude's Messages API sends it: a call's arguments are an object, and `refusal` is the category it declined for. */
function claudeReply({ text, toolCalls = [], tokens = REPLY_TOKENS, refusal }) {
  const answered = toolCalls.length ? 'tool_use' : 'end_turn';

  return {
    id: 'msg_1',
    type: 'message',
    role: 'assistant',
    content: [
      ...(text === undefined ? [] : [{ type: 'text', text }]),
      ...toolCalls.map((call, index) => ({ type: 'tool_use', id: `call_${index}`, name: call.name, input: call.arguments })),
    ],
    stop_reason: refusal ? 'refusal' : answered,
    stop_details: refusal ? { type: 'refusal', category: refusal, explanation: null } : null,
    usage: { input_tokens: tokens.input, output_tokens: tokens.output },
  };
}

const REPLIES = {
  'https://api.openai.com/v1/responses': openaiReply,
  'https://api.anthropic.com/v1/messages': claudeReply,
};

/**
 * Stand the server in for the rest of the case, answering one turn per request.
 * @param {object} t - The case
 * @param {Array<string|{ text?: string, toolCalls?: Array<{ name: string, arguments: object|string }>, tokens?: { input: number, output: number }, refusal?: string }>} turns - The replies in order, a text alone as a string
 * @returns {Array<{ headers: object, body: object }>} Each request, in order, filled as they come
 */
function modelServer(t, turns) {
  const waiting = [...turns];
  const requests = [];

  t.mock.method(globalThis, 'fetch', async (address, init) => {
    const { origin, pathname } = new URL(address);
    const url = `${origin}${pathname}`;

    // OpenAI's own check of the message, made before the request
    if (url === 'https://api.openai.com/v1/moderations') return Response.json({ results: [{ flagged: false }] });

    if (!REPLIES[url]) throw new Error(`model server: unexpected call to ${url}`);

    requests.push({ headers: Object.fromEntries(new Headers(init.headers)), body: JSON.parse(init.body) });
    if (!waiting.length) throw new Error(`model server: request ${requests.length} has no turn left to answer it`);

    const turn = waiting.shift();

    return Response.json(REPLIES[url](typeof turn === 'string' ? { text: turn } : turn));
  });

  return requests;
}

/**
 * One real `ai.request()` on an instance of the case's own, the model answering `turns`.
 * @param {object} t - The case
 * @param {object} options - `turns`, as modelServer() takes them, and the request's own options
 * @returns {{ answer: Promise<object>, requests: Array<{ headers: object, body: object }>, calls: Array<{ level: string, line: string }> }}
 *   The request's answer, what the model was sent, and each line the request wrote, as ownContext() records them
 */
function askModel(t, { turns, ...request }) {
  const requests = modelServer(t, turns);
  const { ctx, calls } = ownContext(ownOmega());

  return { answer: ctx.ai.request({ messages: [{ role: 'user', content: 'Where is order 42?' }], ...request }), requests, calls };
}

module.exports = { CLAUDE_PROVIDERS, REAL_PROVIDERS, REPLY_TOKENS, modelServer, askModel };
