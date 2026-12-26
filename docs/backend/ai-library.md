# AI Library

`ctx.ai.request({ provider, model, messages, ... })` is the unified entry for all AI calls (`omega.ai` outside a request; `ctx.ai` logs through the request). Provider-agnostic surface: same options shape, same return shape.

| Provider | Default model | Notes |
|---|---|---|
| `openai` | `gpt-5.4-mini` | Better at structured JSON via JSON schema |
| `anthropic` | `claude-opus-5-6` | Better at SVG illustrations and creative output |
| `claude-code` | `claude-opus-5-6` | Same Claude models as `anthropic`, but bills a Claude Pro/Max **subscription** instead of API credits |

- `ai.defaultModel(provider)` answers a provider's default, so a caller can report it.

Return shape (same for all providers): `{ content, output, tokens, raw }`, plus `toolCalls` and `stopReason` when tools are in play (see Tools below).

API keys: `OPENAI_API_KEY`, `ANTHROPIC_API_KEY` (process.env or config).

**A model can decline a request.** That is an error on every provider, never an empty answer, and `retries` never asks again.

- On the two Claude providers it reads `<provider>: <model> refused the request (category: <category>)`.
- On OpenAI it reads `openai: <model> refused the request (reason: <reason>)`, the reason being the model's own sentence.
- A reply that names no category or reason reads `none given`. The tokens count only on the provider's own total.

## Claude models

- Both Claude providers read one list, `src/omega/libraries/ai/claude-models.js`: each model's price, whether it takes a `temperature`, and whether it thinks before it answers.
- **Opus 5.6, the default, needs 30-day data retention at Anthropic.**
- **`temperature`** goes only to a model that takes one, 0.7 when the call names none. The newer models refuse the setting, so a caller's own is left out for them.
- **Room to think.** `maxTokens` is the room for the answer, 2,048 when the call names none. A model that thinks first counts its thinking toward the same limit, so omega asks for 8,000 more, never above 21,333. A caller's own higher number is sent as written.
- **A model the list lacks** is sent as written, with no `temperature` and the same room to think, and is priced as the default. One warning per call names it, and a `temperature` it dropped.
- **`timeout`** is how long a Claude call may take, in milliseconds, 600000 when none is given.
- Haiku 5.5 costs $0.50 and $2.50 per million tokens once a prompt passes 100,000 tokens. The list holds only its lower price, so such a call is reported too cheap.

## A JSON reply

- `response: 'json'` answers an object or a list on every provider, or throws. It never answers the raw text.
- `schema` enforces the structure on OpenAI (a real JSON schema), and is written into the system prompt on the two Claude providers.
- The JSON is what stands from the first `{` or `[` to the last bracket matching it, read as JSON5. Code fences and a sentence before or after it fall away.
- It never guesses. A reply cut off midway, two objects in a row, or a stray bracket ahead of the JSON is an error. A bracket that reads by itself, such as `[1]`, is taken as the answer.
- The error names the provider and what was wrong: `<provider> sent no readable JSON: <reason>`. The reply itself is on the error as `reply`, which no log line shows, since it can hold a person's name.
- On OpenAI a bad reply is a `parse` failure, so `retries` asks again. The log names the response's id and status, never the whole response.

## Prompt forms: one internal shape

`normalizeOptions()` runs once at the top of `ai.request()` and collapses every prompt/message form into ONE internal shape before any provider sees it:

- `options.prompt` becomes `[{ role, content }, ...]`: canonical segments, the universal prompt injections as the leading `system` segment, every caller segment already resolved.
- `options.message` becomes `{ content }`: already resolved, with its `path` consumed.

**Every `{ path }` is read and templated at that one point**, so the openai, anthropic and claude-code formatters all receive the same text. Neither the injections nor a prompt file can go missing on one provider and not another.

The two accepted prompt forms:

- **Object** — `{ path|content, settings }`, one implicit `system` segment.
- **Array** — `[{ role, path|content, settings }, ...]`, one segment per role (`system` | `developer` | `user` | `assistant`, defaulting to `system`), order preserved. One OpenAI caveat: a trailing `user` segment followed by a `message` is popped by the consecutive-role dedupe there, while the Claude providers merge the two turns.

On the Claude providers (`anthropic`, `claude-code`) `system` + `developer` segments join into the `system` string and `user` + `assistant` segments become leading turns; OpenAI emits one Responses item per segment.

### Ambiguity is an error

There are no silent winners. A call that gives the same slot two texts is refused, and the error names both:

| Input | Why it throws |
|---|---|
| `prompt: { path, content }` (or any array segment with both) | Two candidate texts for one segment. Pass the file path or the inline content. |
| `message: { path, content }` | Same, for the user message. |
| `prompt` + a `system`-role turn in `messages[]` | Two system prompts in one call. Pass the prompt or the system turn. |
| `prompt` + any non-empty `messages[]` | `messages[]` is the whole conversation on every provider, so the prompt would be dropped. Move it in as a system turn, or drop `messages[]`. |

A prompt file that is missing, unreadable, or a directory throws from the same one point, naming the input (`options.prompt[1]`, `options.message`, …).

## Token accounting

`r.tokens` is the usage of THAT call — `{ total, input, output }`, each `{ count, price }`, priced from the model table. Summing `r.tokens` across calls is therefore correct. When a call retries internally (OpenAI's `retries` / `retryTriggers`), `r.tokens` is the usage of the attempt that resolved it; the discarded attempts count only on the PROVIDER instance's totals (`provider.tokens`), not in the returned report and not in `ai.tokens`.

The running totals live on the instances: `ai.tokens` counts every call made through that `AI` instance (all providers combined; `ctx.ai` is one per request), and each provider instance keeps its own. Callers never share a tokens object, so parallel requests report their own usage.

## Image generation (OpenAI)

`ctx.ai.image({ prompt, ... })` generates an image via OpenAI's image model (`gpt-image-2` by default). Separate from `request()` because the return type is bytes, not text: it bypasses moderation, token accounting, schema, and prompt-normalization (none apply to image gen).

```js
const ai = ctx.ai;
const { buffer, b64, mime, revisedPrompt } = await ai.image({
  prompt: 'Minimal flat vector illustration of a rocket, undraw.co style, blue + white, no text.',
  size: '1024x1024',   // 1024x1024 | 1536x1024 | 1024x1536 | auto (default 1024x1024)
  quality: 'medium',   // low | medium | high | auto (default medium)
  background: 'opaque', // transparent | opaque | auto (opt-in)
  n: 1,                // default 1; n > 1 returns an array
});
// buffer is a PNG Buffer; b64 is the same data base64-encoded.
```

Return shape (single image): `{ buffer, b64, mime, revisedPrompt, model, size, quality, raw }`. With `n > 1` it returns an array of those.

`gpt-image-2` always returns base64 (no URL round-trip). Generation is slow — `medium`/`1024²` ≈ 40-50s; the default request timeout is 5 minutes. Only `openai` implements `image()`; calling it on another provider throws.

API key resolution is the same as `request()` — `OPENAI_API_KEY` (process.env or config).

## Tools — cross-provider function calling (agentic loops)

Tools are nested under `options.tools` and opt-in — when omitted, no tools are sent and behavior is identical to a plain request.

- `tools.list` — array of tool definitions. **Normalized function tools** (`{ name, description, parameters }` where `parameters` is a JSON Schema object — `type: 'function'` optional) work on EVERY provider. Provider-specific hosted tools (e.g. `{ type: 'web_search' }`, `{ type: 'code_interpreter' }`) pass verbatim on OpenAI and throw a clear error on Anthropic/claude-code.
- `tools.choice` *(optional)* — `'auto' | 'required' | 'none'`, or `{ name: 'tool_name' }` to force a specific tool. Mapped per provider (Anthropic: `auto`/`any`/`none`/`tool`).
  - Opus 5.5, Sonnet 5.5, Fable 5.1 and every later one refuse a forced tool, `'required'` or one by name. Anthropic's error reaches the caller as it is. `'auto'` works everywhere.

When the model decides to call tools, the response carries them in normalized form:

- `r.toolCalls`: `[{ id, name, arguments }]`, `arguments` already parsed to an object, `{}` for a call with none.
  - Arguments that cannot be read are an error, so no tool runs on half a call: `<provider>: the arguments of the tool "<tool>" cannot be read: <reason>`. It quotes none of them, since they can hold a customer's details.
  - On OpenAI that is a `parse` failure too, so `retries` asks again.
  - On the Claude providers it can only come from an earlier turn of the caller's own `messages`, and nothing is sent.
- `r.stopReason` — `'tool_use' | 'end' | 'max_tokens'`.

A tool-call turn legitimately has `content: ''` — `response: 'json'` parsing is skipped on tool-call turns (the caller is expected to continue the loop, not consume a final answer).

### Loop continuation via `options.messages`

Structured conversations pass the full turn history through `options.messages` with two cross-provider conventions:

- Assistant tool-call turn: `{ role: 'assistant', content?, toolCalls: [{ id, name, arguments }] }`, or replay the provider's raw blocks (`{ role: 'assistant', content: r.raw.content }`) on Anthropic.
  - The raw blocks keep the model's thinking, and `toolCalls` drops it.
  - Replay raw blocks under the same system prompt, tools and earlier messages. Opus 5.6 refuses a changed one with a 400.
- Tool result turn: `{ role: 'tool', toolCallId, content }` — consecutive tool results merge into one Anthropic user turn of `tool_result` blocks; OpenAI gets `function_call_output` items.

```js
const ai = ctx.ai;
const messages = [
  { role: 'system', content: 'Use tools to answer.' },
  { role: 'user', content: 'What is the weather in Paris?' },
];
const tools = { list: [{ name: 'get_weather', description: '...', parameters: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] } }] };

const first = await ai.request({ provider: 'anthropic', messages, tools });
// first.stopReason === 'tool_use'; first.toolCalls = [{ id, name: 'get_weather', arguments: { city: 'Paris' } }]

messages.push({ role: 'assistant', content: first.raw.content });    // or { role: 'assistant', toolCalls: first.toolCalls }
messages.push({ role: 'tool', toolCallId: first.toolCalls[0].id, content: '{"temp":"21C"}' });

const second = await ai.request({ provider: 'anthropic', messages, tools });
// second.stopReason === 'end'; second.content is the final answer
```

`normalizeOptions()` detects structured conversations (tool turns / toolCalls / raw blocks) and leaves them intact — only the system turn gets the universal prompt injections. Plain-text `messages[]` keep their legacy behavior, except OpenAI now sends ALL turns (previously middle turns were dropped in favor of prompt/message/history).

### Hosted web search (OpenAI only)

```js
const r = await ai.request({
  model: 'gpt-5.4',
  response: 'json',
  reasoning: { effort: 'medium' },
  tools: { list: [{ type: 'web_search' }] },
  prompt: { path: '.../research/system.md', settings },
  message: { path: '.../research/user.md', settings },
});
```

URL citations live in the returned `output` (message content) as `annotations` of type `url_citation`.

## `test` provider — deterministic scripted AI for test suites

`provider: 'test'` is the AI analog of the `test` payment provider: a first-class provider that suites drive with directives in the LAST user message, so consumer routes exercise their full loop (Firestore writes, usage, locks, tool execution) against the real emulator with zero paid API calls. It **refuses to run outside development/testing**.

Directives form a sequence consumed across loop turns (call N executes directive N-1, indexed by ctx turns after the last user turn). Directive values must not contain `]]` internally (a trailing JSON `]` is fine).

The directive source is resolved in order: the last `messages[]` user turn → `message.content` → **`message.settings` values** (flattened raw). That last fallback makes path-based routes (`message: { path, settings }` — the idiomatic @omega.js/backend prompt-template style) scriptable as-is: embed the directive in whatever request field gets interpolated into the template (e.g. a chat's `message`, a quiz's `topic`).

| Directive | Behavior |
|---|---|
| `[[tool:name {json}]]` | Emit one tool call this step (`stopReason: 'tool_use'`) |
| `[[tools:[{"name":"a","arguments":{}}, ...]]]` | Emit parallel tool calls this step. A list or arguments that cannot be read throw, naming `test` and the tool |
| `[[reply:{json}]]` | Final reply. Under `response: 'json'` it is read as any provider's is, so a plain-text one throws |
| `[[delay:ms]]` | Modifier — delay the NEXT step (max 30s) |
| `[[error:msg]]` | Throw at this step |
| *(none / exhausted)* | Echo reply: `Echo: <message>` (`{ message }` in json mode) |

## `claude-code` provider — subscription billing

The `claude-code` provider hits the same Claude Messages API as `anthropic`, but authenticates with a **Claude Code OAuth token** (`Authorization: Bearer ...` + `anthropic-beta: oauth-2025-04-20`) so usage bills the Claude Pro/Max subscription tied to the token rather than API credits.

It is **pure HTTPS** — no `claude` binary, no subprocess — so it runs in Cloud Functions / CI / anywhere Node runs.

Token resolution (first match wins): `options.apiKey` / constructor key → `config.claude_code.oauth_token` → `process.env.CLAUDE_CODE_OAUTH_TOKEN`.

Mint the token with `claude setup-token` (valid ~1 year). When it expires, requests 401 — re-mint and update the `CLAUDE_CODE_OAUTH_TOKEN` secret. There is no automatic refresh; renewal is a manual yearly step.

- Each Claude provider sends its own login alone. An `ANTHROPIC_API_KEY` in the environment never rides a `claude-code` call, and an `ANTHROPIC_AUTH_TOKEN` never rides an `anthropic` one.

> **Caveats:** the Bearer/beta subscription path is undocumented and may change. Usage is subject to the subscription's rate limits (not API-tier limits). For high-volume production traffic, prefer `anthropic` + `ANTHROPIC_API_KEY`.

| File | Purpose |
|---|---|
| `src/omega/libraries/ai/index.js` | Unified `AI` class (dispatches by provider; the one normalize point: prompt/message forms, prompt-file loading, universal injections, ambiguity guards; structured-messages detection) |
| `src/omega/libraries/ai/prompt.js` | Shared prompt-segment normalization + content/prompt-file loading, called by the normalize point (and again, idempotently, by a directly constructed provider) |
| `src/omega/libraries/ai/tokens.js` | Token accounting helpers (per-call report, running counters) |
| `src/omega/libraries/ai/claude-models.js` | The one list of Claude models, their prices and what each takes, for both Claude providers |
| `src/omega/libraries/ai/tool-arguments.js` | The one reader of a tool call's arguments, for every provider |
| `src/omega/libraries/ai/providers/openai.js` | OpenAI provider (Responses API; direct-messages mode + tool envelopes) |
| `src/omega/libraries/ai/providers/anthropic.js` | Anthropic provider (Claude Messages API, x-api-key, API credits, native tool_use) |
| `src/omega/libraries/ai/providers/claude-code.js` | claude-code provider (Claude Messages API, OAuth Bearer, subscription billing, native tool_use) |
| `src/omega/libraries/ai/providers/anthropic-format.js` | What both Claude providers share: tool defs, message building, the request body and the reading of a reply |
| `src/omega/libraries/ai/providers/test.js` | Deterministic `test` provider (scripted directives; dev/testing only) |
