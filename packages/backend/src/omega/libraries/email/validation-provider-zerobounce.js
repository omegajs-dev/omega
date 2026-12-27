const fetch = require('wonderful-fetch');
const { envReader } = require('../env.js');
const { redactTextForLog, keyNames } = require('../../helpers/log-redaction.js');

/**
 * @param {string} email
 * @param {object} [options]
 * @param {object} [options.env] - The env object the key is read from (default `process.env`)
 * @param {object} [options.ctx] - The Context to log through (default the console)
 * @returns {Promise<{ valid: boolean, status?: string, subStatus?: string, error?: string, provider: string }>}
 */
async function verify(email, { env, ctx = console } = {}) {
  try {
    const data = await fetch(
      `https://api.zerobounce.net/v2/validate?api_key=${envReader({ env }).get('ZEROBOUNCE_API_KEY')}&email=${encodeURIComponent(email)}`,
      { response: 'json', timeout: 60000 },
    );

    if (data.error) {
      ctx.error('ZeroBounce API error:', redactTextForLog(data.error));
      return { valid: true, error: data.error, provider: 'zerobounce' };
    }

    if (!data.status) {
      // By its fields alone: the answer holds the address and the name behind it
      ctx.error('ZeroBounce unexpected response, its fields:', keyNames(data));
      return { valid: true, error: 'Unexpected response format', provider: 'zerobounce' };
    }

    // 'valid', 'catch-all', 'unknown' are allowed; everything else is blocked
    const zbValid = data.status === 'valid'
      || data.status === 'catch-all'
      || data.status === 'unknown';

    return {
      valid: zbValid,
      status: data.status,
      subStatus: data.sub_status || null,
      provider: 'zerobounce',
    };
  } catch (e) {
    ctx.error('ZeroBounce validation error:', redactTextForLog(e));
    return { valid: true, error: e.message, provider: 'zerobounce' };
  }
}

module.exports = { verify };
