/**
 * Anthropic provider for the unified AI library.
 *
 * Public surface matches the OpenAI provider:
 *   new Anthropic(ctx, key).request(options) → { content, output, tokens, raw }
 *
 * Maps the Claude Messages API onto the OpenAI provider's option shape so callers
 * can swap providers without rewriting call sites.
 */
const format = require('./anthropic-format.js');
const { DEFAULT_MODEL, MODEL_TABLE, resolveModel } = require('../claude-models.js');
const { hideKeyInError } = require('../hide-key.js');
const { createParts } = require('../parts.js');
const { emptyTokens, buildTokens, addTokens } = require('../tokens.js');
const env = require('../../env.js');
const { redactTextForLog } = require('../../../helpers/log-redaction.js');

function Anthropic(ctx, key) {
  const self = this;

  self.ctx = ctx;
  self.omega = ctx?.omega;
  self.user = ctx?.user;
  self.key = key
    || self.omega?.config?.anthropic?.key
    || env.get('ANTHROPIC_API_KEY');

  // Running counter across every call this provider instance makes. Each call
  // reports its OWN usage — this is the instance total.
  self.tokens = emptyTokens();

  return self;
}

Anthropic.prototype.request = async function (options) {
  const self = this;
  const ctx = self.ctx;

  if (!self.key) {
    throw new Error('Anthropic API key not configured (set ANTHROPIC_API_KEY)');
  }

  const timeout = options.timeout || format.DEFAULT_TIMEOUT;

  // The SDK is heavy, so it loads on the first Anthropic request alone
  const SDK = require('@anthropic-ai/sdk');
  const client = new SDK({
    apiKey: self.key,
    // Left undefined, the SDK reads ANTHROPIC_AUTH_TOKEN by itself and sends that login too
    authToken: null,
    timeout,
  });

  const model = resolveModel(options, ctx);
  const requestBody = format.buildRequestBody(options, model, 'anthropic');
  const parts = options.onPart ? createParts(options) : null;

  let raw;

  try {
    raw = await format.sendMessage(client, requestBody, { onText: parts?.text, timeout }, 'anthropic');
  } catch (e) {
    ctx?.error?.('Anthropic request failed:', redactTextForLog(hideKeyInError(e, self.key)));
    throw e;
  }

  // Usage for THIS response, then rolled into the instance counter: the caller gets
  // its own usage, never a running total
  const tokens = buildTokens(raw.usage?.input_tokens, raw.usage?.output_tokens, model);

  addTokens(self.tokens, tokens);

  const reply = format.readReply(raw, { model: model.name, response: options.response }, 'anthropic');
  parts?.end(reply.content);

  return { ...reply, tokens };
};

// The model a request with none set asks for
Anthropic.DEFAULT_MODEL = DEFAULT_MODEL;

module.exports = Anthropic;

// Exposed for unit tests. Not part of the public API.
module.exports._internals = {
  MODEL_TABLE,
};
