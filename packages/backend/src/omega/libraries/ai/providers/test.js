/**
 * Test provider: a deterministic, first-class AI provider for test suites. It
 * REFUSES to run in production.
 *
 * Directives in the LAST user message script it, as a SEQUENCE consumed across the
 * turns of a tool loop: `[[tool:name {json}]]`, `[[tools:[...]]]`, `[[reply:...]]`,
 * `[[delay:ms]]`, `[[error:msg]]`. With none left it echoes the message back.
 * The table and the rules: docs/backend/ai-library.md.
 */
const JSON5 = require('json5');
const { isTesting } = require('@omega.js/config/environment');
const { isPlainObject } = require('@omega.js/config/merge');
const { parseJsonReply } = require('@omega.js/devkit/parse-json-reply');
const { emptyTokens, buildTokens, addTokens } = require('../tokens.js');
const { parseToolArguments, unreadableArguments } = require('../tool-arguments.js');

// The test provider bills nothing — counts are simulated, prices stay zero
const MODEL_CONFIG = { input: 0, output: 0 };

// The closing `]]` must not be followed by another `]` so directive values may
// END with a JSON `]` (e.g. [[tools:[...]]]); `]]` strictly INSIDE a value is
// still unsupported
const DIRECTIVE_REGEX = /\[\[(tool|tools|reply|delay|error)(?::([\s\S]*?))?\]\](?!\])/g;

// A tool's name where a call of a [[tools:[...]]] list opens with it
const TOOL_NAME_REGEX = /(?:^|[[,])\s*\{\s*["']?name["']?\s*:\s*["']([\w-]+)["']/g;

function TestProvider(ctx, key) {
  const self = this;

  self.ctx = ctx;
  self.omega = ctx?.omega;
  self.key = key || 'test';

  // Running counter across every call this provider instance makes. Each call
  // reports its OWN usage — this is the instance total.
  self.tokens = emptyTokens();

  return self;
}

TestProvider.prototype.request = async function (options) {
  const self = this;

  options = options || {};

  assertAllowedEnvironment(self.omega, { env: options.env });

  const messages = Array.isArray(options.messages) ? options.messages : [];
  const lastUserMessage = [...messages].reverse().find((m) => m.role === 'user' && typeof m.content === 'string');
  // Path-based messages ({ path, settings }) are rendered inside the real
  // providers, so directives arrive via the settings values — read them too.
  const scriptSource = lastUserMessage?.content
    || stringifyLoose(options.message?.content)
    || stringifyLoose(options.message?.settings)
    || '';

  const { steps, cleanText } = parseScript(scriptSource);

  // Which step of the script is this call? One ctx turn is appended per
  // loop iteration, so call N sees N-1 ctx turns after the last user turn.
  const lastUserIdx = messages.lastIndexOf(lastUserMessage);
  const stepIndex = messages.slice(lastUserIdx + 1).filter((m) => m.role === 'assistant').length;

  const step = steps[stepIndex] || { type: 'echo' };

  // Simulated token accounting so usage/cost paths execute. Counted for THIS
  // call only — the instance counter is added to once the output is known.
  const inputChars = messages.reduce((n, m) => n + stringifyLoose(m.content).length, 0) || scriptSource.length;
  const inputCount = Math.ceil(inputChars / 4);

  if (step.delay) {
    await new Promise((resolve) => setTimeout(resolve, Math.min(step.delay, 30000)));
  }

  if (step.type === 'error') {
    throw new Error(step.message || 'Test provider scripted error');
  }

  if (step.type === 'tools') {
    const toolCalls = step.calls.map((call, i) => ({
      id: `call_test_${stepIndex}_${i}`,
      name: call.name,
      arguments: call.arguments,
    }));

    const tokens = buildTokens(inputCount, 10 * toolCalls.length, MODEL_CONFIG);

    addTokens(self.tokens, tokens);

    return {
      content: '',
      output: [],
      tokens: tokens,
      raw: { provider: 'test', step: stepIndex, toolCalls },
      toolCalls,
      stopReason: 'tool_use',
    };
  }

  // Final reply — scripted or echo
  let text;

  if (step.type === 'reply') {
    text = step.content;
  } else {
    text = `Echo: ${cleanText || '(empty)'}`;

    if (options.response === 'json') {
      text = JSON.stringify({ message: text });
    }
  }

  const tokens = buildTokens(inputCount, Math.ceil(text.length / 4), MODEL_CONFIG);

  addTokens(self.tokens, tokens);

  return {
    content: options.response === 'json' ? parseJsonReply(text, 'test') : text,
    output: [{ type: 'text', text }],
    tokens: tokens,
    raw: { provider: 'test', step: stepIndex },
    toolCalls: [],
    stopReason: 'end',
  };
};

/**
 * Parse the directive script out of a message. Returns the ordered steps and
 * the message text with directives stripped (the echo source).
 */
function parseScript(rawSource) {
  // Consumers may markdown-escape user input before it reaches the provider
  // (\[\[tool:...\]\]) — unescape so directives still parse
  const source = String(rawSource || '').replace(/\\([\\`*_{}[\]()#+\-.!~|>])/g, '$1');

  const steps = [];
  let pendingDelay = 0;
  let match;

  DIRECTIVE_REGEX.lastIndex = 0;

  while ((match = DIRECTIVE_REGEX.exec(source)) !== null) {
    const [, type, value] = match;

    if (type === 'delay') {
      pendingDelay = parseInt(value, 10) || 0;
      continue;
    }

    const step = buildStep(type, value);
    step.delay = pendingDelay;
    pendingDelay = 0;

    steps.push(step);
  }

  // Trailing delay with no following directive → delay the default echo
  if (pendingDelay) {
    steps.push({ type: 'echo', delay: pendingDelay });
  }

  const cleanText = source.replace(DIRECTIVE_REGEX, '').trim();

  return { steps, cleanText };
}

function buildStep(type, value) {
  if (type === 'error') {
    return { type: 'error', message: (value || '').trim() };
  }

  if (type === 'reply') {
    return { type: 'reply', content: (value || '').trim() };
  }

  if (type === 'tools') {
    return { type: 'tools', calls: readCalls(value || '') };
  }

  // tool:name {json}
  const trimmed = (value || '').trim();
  const spaceIdx = trimmed.search(/\s/);
  const name = spaceIdx < 0 ? trimmed : trimmed.slice(0, spaceIdx);
  const argsRaw = spaceIdx < 0 ? '' : trimmed.slice(spaceIdx);

  return {
    type: 'tools',
    calls: [{ name, arguments: parseToolArguments(argsRaw, 'test', name) }],
  };
}

/**
 * The calls of a `[[tools:[...]]]` list, each one's arguments read as `[[tool:name {json}]]`
 * reads them. A list that cannot be read is an error naming the tools written in it.
 */
function readCalls(value) {
  const tools = [...value.matchAll(TOOL_NAME_REGEX)].map((match) => match[1]).join(', ') || 'tools';
  let calls;

  try {
    calls = JSON5.parse(value);
  } catch (e) {
    throw unreadableArguments('test', tools, e.message);
  }

  if (!Array.isArray(calls) || !calls.every((call) => call?.name)) {
    throw unreadableArguments('test', tools, 'the directive is not a list of { name, arguments }');
  }

  return calls.map((call) => ({ name: call.name, arguments: parseToolArguments(call.arguments, 'test', call.name) }));
}

function assertAllowedEnvironment(omega, { env = process.env } = {}) {
  // The Omega instance's environment detection is the SSOT when in scope
  if (omega && typeof omega.isDevelopment === 'function' && typeof omega.isTesting === 'function') {
    if (omega.isDevelopment() || omega.isTesting()) {
      return;
    }

    throw new Error('AI test provider is only available in development or testing environments');
  }

  // No Omega instance (pure unit tests): allow only under explicit test/emulator signals,
  // read from the request's own `env` (default `process.env`)
  if (env.FUNCTIONS_EMULATOR || isTesting({ env })) {
    return;
  }

  throw new Error('AI test provider is only available in development or testing environments');
}

function stringifyLoose(content) {
  if (typeof content === 'string') {
    return content;
  }

  if (Array.isArray(content)) {
    return content.map((c) => c?.text || '').join('\n');
  }

  // Plain objects (e.g. prompt-template settings) flatten to their raw values
  // so directives embedded in them stay parseable (JSON.stringify would escape
  // the quotes inside a directive's JSON payload)
  if (isPlainObject(content)) {
    return Object.values(content)
      .map((value) => (typeof value === 'string' ? value : `${value}`))
      .join('\n');
  }

  return content ? String(content) : '';
}

module.exports = TestProvider;

// Exposed for unit tests. Not part of the public API.
module.exports._internals = {
  parseScript,
  buildStep,
};
