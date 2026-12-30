/**
 * Claude Code provider: calls Claude over plain HTTPS (no `claude` binary) with a
 * Claude Pro/Max OAuth token, so usage bills that subscription, not API credits,
 * under the subscription's rate limits.
 *
 * The token comes from `claude setup-token` and lasts about a year: when requests
 * 401, re-mint it and update the CLAUDE_CODE_OAUTH_TOKEN secret. The Bearer/beta
 * path is undocumented and may change (docs/backend/ai-library.md).
 */
const format = require('./anthropic-format.js');
const { DEFAULT_MODEL, MODEL_TABLE, resolveModel } = require('../claude-models.js');
const { hideKeyInError } = require('../hide-key.js');
const { createParts } = require('../parts.js');
const { emptyTokens, buildTokens, addTokens } = require('../tokens.js');
const env = require('../../env.js');
const { redactTextForLog } = require('../../../helpers/log-redaction.js');

const OAUTH_BETA = 'oauth-2025-04-20';

function ClaudeCode(ctx, key) {
  const self = this;

  self.ctx = ctx;
  self.omega = ctx?.omega;
  self.user = ctx?.user;
  self.token = key
    || self.omega?.config?.claude_code?.oauth_token
    || env.get('CLAUDE_CODE_OAUTH_TOKEN');

  // Running counter across every call this provider instance makes. Each call
  // reports its OWN usage — this is the instance total.
  self.tokens = emptyTokens();

  return self;
}

ClaudeCode.prototype.request = async function (options) {
  const self = this;
  const ctx = self.ctx;

  const token = options.apiKey || self.token;

  if (!token) {
    throw new Error('claude-code provider requires a Claude OAuth token (set CLAUDE_CODE_OAUTH_TOKEN via `claude setup-token`)');
  }

  const timeout = options.timeout || format.DEFAULT_TIMEOUT;

  // The SDK is heavy, so it loads on the first request of this provider alone.
  // We use the SDK purely as an HTTP client — `authToken` makes it send
  // `Authorization: Bearer <token>` instead of `x-api-key`, and the beta header
  // selects the subscription (OAuth) billing path. No `claude` binary involved.
  const SDK = require('@anthropic-ai/sdk');
  const client = new SDK({
    authToken: token,
    // Left undefined, the SDK reads ANTHROPIC_API_KEY by itself and sends that login too
    apiKey: null,
    timeout,
    defaultHeaders: { 'anthropic-beta': OAUTH_BETA },
  });

  const model = resolveModel(options, ctx);
  const requestBody = format.buildRequestBody(options, model, 'claude-code');
  const parts = options.onPart ? createParts(options) : null;

  let raw;

  try {
    raw = await format.sendMessage(client, requestBody, { onText: parts?.text, timeout }, 'claude-code');
  } catch (e) {
    ctx?.error?.('claude-code request failed:', redactTextForLog(hideKeyInError(e, token)));
    throw e;
  }

  // Usage for THIS response, then rolled into the instance counter: the caller gets
  // its own usage, never a running total. The price is informational, since a
  // subscription bills flat.
  const tokens = buildTokens(raw.usage?.input_tokens, raw.usage?.output_tokens, model);

  addTokens(self.tokens, tokens);

  const reply = format.readReply(raw, { model: model.name, response: options.response }, 'claude-code');
  parts?.end(reply.content);

  return { ...reply, tokens };
};

// The model a request with none set asks for
ClaudeCode.DEFAULT_MODEL = DEFAULT_MODEL;

module.exports = ClaudeCode;

// Exposed for unit tests. Not part of the public API.
module.exports._internals = {
  MODEL_TABLE,
};
