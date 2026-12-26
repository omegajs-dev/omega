/**
 * Shared contact inference library
 *
 * Infers first/last name and company from an email address using AI.
 * Requires OPENAI_API_KEY to be set.
 *
 * Usage:
 *   const { inferContact } = require('./libraries/infer-contact.js');
 *   const result = await inferContact(email, ctx);
 *   // { firstName, lastName, company, confidence, method }
 */
const path = require('path');
const { titleCase } = require('@omega.js/client/modules/text-case.js');
const { envReader } = require('./env.js');
const { keyNames, redactTextForLog } = require('../helpers/log-redaction.js');

const PROMPT_PATH = path.join(__dirname, 'prompts', 'infer-contact.md');

/**
 * Infer contact info from email address using AI
 *
 * @param {string} email - Email address
 * @param {object} ctx - Assistant instance (for AI access)
 * @param {object} [options]
 * @param {object} [options.env] - The env object the key is read from (default `process.env`)
 * @returns {{ firstName: string, lastName: string, company: string, confidence: number, method: string }}
 */
async function inferContact(email, ctx, { env } = {}) {
  const apiKey = envReader({ env }).get('OPENAI_API_KEY');

  if (apiKey) {
    const aiResult = await inferContactWithAI(email, ctx, apiKey);
    if (aiResult) {
      return aiResult;
    }
    ctx?.log('inferContact: AI returned null, falling back to empty result');
    ctx?.debug('inferContact: AI returned null for:', email);
  } else {
    ctx?.log('inferContact: OPENAI_API_KEY not set, skipping AI inference');
    ctx?.debug('inferContact: OPENAI_API_KEY not set, skipped:', email);
  }

  return { firstName: '', lastName: '', company: '', confidence: 0, method: 'none' };
}

/**
 * Use AI to infer contact info from email
 *
 * @param {string} email - Email address
 * @param {object} ctx - Assistant instance
 * @param {string} apiKey - The OpenAI key the request is made with
 * @returns {object|null} Inferred contact or null on failure
 */
async function inferContactWithAI(email, ctx, apiKey) {
  try {
    const result = await ctx.ai.request({
      apiKey,
      model: 'gpt-5.4-mini',
      timeout: 60000,
      maxTokens: 1024 * 2,
      moderate: false,
      response: 'json',
      prompt: {
        path: PROMPT_PATH,
      },
      message: {
        content: `Email: ${email}`,
      },
    });

    const parsed = result?.content;
    if (parsed?.firstName !== undefined) {
      const inferred = {
        firstName: titleCase(parsed.firstName || ''),
        lastName: titleCase(parsed.lastName || ''),
        company: titleCase(parsed.company || ''),
        confidence: typeof parsed.confidence === 'number' ? parsed.confidence : 0.5,
        method: 'ai',
      };
      if (!inferred.firstName && !inferred.lastName && !inferred.company) {
        ctx?.log('inferContactWithAI: AI parsed response had ALL fields empty');
        ctx?.debug(`inferContactWithAI: AI parsed response had ALL fields empty for ${email}. Raw:`, parsed);
      }
      return inferred;
    }

    ctx?.log(`inferContactWithAI: AI response missing firstName, its fields: ${keyNames(parsed)}`);
    ctx?.debug(`inferContactWithAI: AI response missing firstName for ${email}. Raw result:`, result);
  } catch (e) {
    ctx?.error('inferContactWithAI: Failed:', redactTextForLog(e));
    // An unreadable reply is on its error, whose print leaves it out
    ctx?.debug(`inferContactWithAI: Failed for ${email}. Raw:`, e.reply || e);
  }

  return null;
}

module.exports = { inferContact };
