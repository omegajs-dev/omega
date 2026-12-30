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

/** How a call ends whose text or picture was found harmful, and one that could not be checked, as `assert.rejects` takes it. */
const BLOCKED = { code: 451, message: 'Your request was blocked, because it looks harmful. Please change it and try again.' };
const UNCHECKED = { code: 503, message: 'Your request could not be checked for harmful content just now. Please try again in a moment.' };

/** What OpenAI's check answers: one verdict for each entry of the `input` it was sent, harmful where `isHarmful(entry, index)` says so. */
const verdicts = ({ input }, isHarmful = () => false) => Response.json({ results: input.map((entry, index) => ({ flagged: isHarmful(entry, index) })) });

// Three checks for modelServer()'s `check`: one that finds harmful each entry that holds `word`, one that
// is broken at OpenAI, and one whose line stays open until it is given up
const finds = (word) => (body) => verdicts(body, (entry) => JSON.stringify(entry).includes(word));
const breaks = () => Response.json({ error: { type: 'server_error', code: null, message: 'The server had an error.' } }, { status: 500 });
const hangs = (body, signal) => new Promise((resolve, reject) => {
  signal.addEventListener('abort', () => reject(signal.reason), { once: true });
});

/** A turn's text, whole: a turn may name the pieces a stream sends it in. */
const textOf = ({ text, pieces }) => (pieces ? pieces.join('') : text);

/**
 * A turn as OpenAI's Responses API sends it: a call's arguments are text, an object given as its JSON, and
 * `refusal` is the sentence it declined with. One that ran `isOutOfTokens` is `incomplete`.
 */
function openaiReply({ toolCalls = [], tokens = REPLY_TOKENS, refusal, isOutOfTokens, ...turn }) {
  const text = textOf(turn);
  const parts = [
    ...(text === undefined ? [] : [{ type: 'output_text', text }]),
    ...(refusal === undefined ? [] : [{ type: 'refusal', refusal }]),
  ];

  return {
    id: 'resp_1',
    status: isOutOfTokens ? 'incomplete' : 'completed',
    ...(isOutOfTokens && { incomplete_details: { reason: 'max_output_tokens' } }),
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
function claudeReply({ toolCalls = [], tokens = REPLY_TOKENS, refusal, isOutOfTokens, ...turn }) {
  const text = textOf(turn);
  const said = toolCalls.length ? 'tool_use' : 'end_turn';
  const answered = isOutOfTokens ? 'max_tokens' : said;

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

/** A picture as OpenAI's image API sends it, its bytes the turn's text. */
function pictureReply({ text }) {
  return { data: [{ b64_json: Buffer.from(text).toString('base64') }] };
}

/** The pieces a turn's text comes in: its own, else word by word. */
const piecesOf = ({ text, pieces }) => pieces || (text === undefined ? [] : text.split(/(?=\s)/));

/** The events OpenAI streams a turn in: `parts`, the text as it is written, then `last`, which holds the whole reply. */
function openaiEvents(turn) {
  const whole = openaiReply(turn);
  const begun = { ...whole, status: 'in_progress', output: [], usage: null };
  const failure = { ...begun, status: 'failed', error: { code: 'server_error', message: 'The model gave up.' } };

  return {
    first: [{ type: 'response.created', response: begun }],
    parts: piecesOf(turn).map((delta) => ({ type: 'response.output_text.delta', item_id: 'item_1', output_index: 0, content_index: 0, delta })),
    last: turn.ends === 'failed' ? [{ type: 'response.failed', response: failure }] : [{ type: `response.${whole.status}`, response: whole }],
  };
}

/** The events Claude streams a turn in: each block opened, filled and closed, and why it stopped. */
function claudeEvents(turn) {
  const { content, stop_reason, stop_details, usage, ...message } = claudeReply(turn);
  const block = (index, opened, deltas) => [
    { type: 'content_block_start', index, content_block: opened },
    ...deltas.map((delta) => ({ type: 'content_block_delta', index, delta })),
    { type: 'content_block_stop', index },
  ];

  return {
    first: [{ type: 'message_start', message: { ...message, content: [], stop_reason: null, stop_sequence: null, usage: { ...usage, output_tokens: 1 } } }],
    parts: content.flatMap((part, index) => (part.type === 'text'
      ? block(index, { type: 'text', text: '' }, piecesOf(turn).map((text) => ({ type: 'text_delta', text })))
      : block(index, { ...part, input: {} }, [{ type: 'input_json_delta', partial_json: JSON.stringify(part.input) }]))),
    last: [
      { type: 'message_delta', delta: { stop_reason, stop_sequence: null, stop_details }, usage: { output_tokens: usage.output_tokens } },
      { type: 'message_stop' },
    ],
  };
}

const REPLIES = {
  'https://api.openai.com/v1/responses': openaiReply,
  'https://api.openai.com/v1/images/generations': pictureReply,
  'https://api.anthropic.com/v1/messages': claudeReply,
};

const EVENTS = {
  'https://api.openai.com/v1/responses': openaiEvents,
  'https://api.anthropic.com/v1/messages': claudeEvents,
};

// How many bytes of a stream come at once: fewer than an event has, so one is cut wherever it falls
const CHUNK = 50;

/**
 * A turn as a server streams it. It `ends` whole unless the turn says how else: `cut`, the line closed
 * before the last event, `failed`, or `silent`, half of the text said and the line left open.
 */
function streamed(url, turn, signal) {
  const { first, parts, last } = EVENTS[url](turn);
  const isSilent = turn.ends === 'silent';
  const said = isSilent ? parts.slice(0, Math.ceil(parts.length / 2)) : parts;
  const events = [...first, ...said, ...(isSilent || turn.ends === 'cut' ? [] : last)];
  const bytes = Buffer.from(events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''));
  let sent = 0;

  const body = new ReadableStream({
    // A real request that is given up ends its body too
    start: (controller) => signal?.addEventListener('abort', () => controller.error(signal.reason), { once: true }),
    pull(controller) {
      if (sent < bytes.length) {
        controller.enqueue(new Uint8Array(bytes.subarray(sent, sent += CHUNK)));
      } else if (!isSilent) {
        controller.close();
      }
    },
  });

  return new Response(body, { headers: { 'content-type': 'text/event-stream; charset=utf-8' } });
}

/**
 * Stand the server in for the rest of the case, answering one turn per request, as a stream to one that asks for it.
 * @param {object} t - The case
 * @param {Array<string|{ text?: string, pieces?: string[], ends?: 'cut'|'failed'|'silent', isOutOfTokens?: boolean, toolCalls?: Array<{ name: string, arguments: object|string }>, tokens?: { input: number, output: number }, refusal?: string, status?: number, error?: { type: string, message: string } }>} turns -
 *   The replies in order, a text alone as a string. One with a `status` fails with it and OpenAI's `error`.
 *   `pieces` is the text as a stream sends it, and `ends` how that stream stops short (streamed())
 * @param {object} [options]
 * @param {Array<{ headers: object, body: object }>} [options.moderations] - The case's own list, which gets each check OpenAI makes. A check takes no turn
 * @param {function(object, AbortSignal): Response|Promise<Response>} [options.check] - Answers one check by its
 *   body and signal, in place of "not harmful", as `finds()`, `breaks` and `hangs` do
 * @returns {Array<{ headers: object, body: object }>} Each request, in order, filled as they come
 */
function modelServer(t, turns, { moderations = [], check = (body) => verdicts(body) } = {}) {
  const waiting = [...turns];
  const requests = [];

  t.mock.method(globalThis, 'fetch', async (address, init) => {
    const { origin, pathname } = new URL(address);
    const url = `${origin}${pathname}`;
    const isModeration = url === 'https://api.openai.com/v1/moderations';

    if (!isModeration && !REPLIES[url]) throw new Error(`model server: unexpected call to ${url}`);

    const body = JSON.parse(init.body);
    (isModeration ? moderations : requests).push({ headers: Object.fromEntries(new Headers(init.headers)), body });
    if (isModeration) return check(body, init.signal);
    if (!waiting.length) throw new Error(`model server: request ${requests.length} has no turn left to answer it`);

    const next = waiting.shift();
    const turn = typeof next === 'string' ? { text: next } : next;
    if (turn.status) return Response.json({ error: turn.error }, { status: turn.status });

    return body.stream ? streamed(url, turn, init.signal) : Response.json(REPLIES[url](turn));
  });

  return requests;
}

/**
 * An instance of the case's own, so one whose AI remembers no text yet, over the stood-in server.
 * @param {object} t - The case
 * @param {object} [options] - `turns`, `check` and `moderations`, as modelServer() takes them, and `env`, as ownOmega() does
 * @returns {object} `omega`, ownContext()'s `ctx`, `calls` and `logs`, `requests`, what the model was sent, `checks`,
 *   what the check was, and `reports`, the errors that went to Sentry
 */
function ownAi(t, { turns = [], check, moderations: checks = [], env } = {}) {
  const requests = modelServer(t, turns, { check, moderations: checks });
  const omega = ownOmega({ env });
  const reports = [];

  // Sentry is a cloud
  omega.sentry = { captureException: (error) => reports.push(error) };

  return { omega, ...ownContext(omega), requests, checks, reports };
}

/**
 * One real `ai.request()` on an instance of the case's own, the model answering `turns`.
 * @param {object} t - The case
 * @param {object} options - ownAi()'s, and the request's own. One with no `message` asks a question of the
 *   helper's, as a conversation
 * @returns {object} `answer`, the request's promise, and all that ownAi() answers
 */
function askModel(t, { turns, check, moderations, ...request }) {
  const world = ownAi(t, { turns, check, moderations });
  const question = request.message ? {} : { messages: [{ role: 'user', content: 'Where is order 42?' }] };

  return { ...world, answer: world.ctx.ai.request({ ...question, ...request }) };
}

module.exports = {
  CLAUDE_PROVIDERS, REAL_PROVIDERS, REPLY_TOKENS, BLOCKED, UNCHECKED,
  verdicts, finds, breaks, hangs, modelServer, ownAi, askModel,
};
