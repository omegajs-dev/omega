const fetch = require('wonderful-fetch');
const { envReader } = require('../env.js');
const { redactTextForLog, keyNames } = require('../../helpers/log-redaction.js');

// NeverBounce numeric → textcode map. The v4 single/check API returns `result` as a
// textcode STRING ('valid', 'invalid', ...); numeric codes only appear in other
// response modes. Tolerate both: reading only one could silently fail every check,
// and so skip the marketing sync of every signup.
const NUMERIC_RESULT_MAP = {
  0: 'valid',
  1: 'invalid',
  2: 'disposable',
  3: 'catchall',
  4: 'unknown',
};

// valid, catchall, unknown are allowed; invalid, disposable are blocked
const ALLOWED_RESULTS = new Set(['valid', 'catchall', 'unknown']);

/**
 * Normalize a NeverBounce single-check `result` into { valid, status }.
 * Accepts textcode strings (canonical) or numeric codes; 'catch-all' → 'catchall'.
 *
 * @param {string|number} result - NeverBounce `result` field
 * @returns {{ valid: boolean, status: string }}
 */
function parseResult(result) {
  const status = typeof result === 'number'
    ? (NUMERIC_RESULT_MAP[result] || 'unknown')
    : String(result).toLowerCase().replace('-', '');

  return { valid: ALLOWED_RESULTS.has(status), status };
}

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
      `https://api.neverbounce.com/v4.2/single/check?key=${envReader({ env }).get('NEVERBOUNCE_API_KEY')}&email=${encodeURIComponent(email)}`,
      { response: 'json', timeout: 60000 },
    );

    if (data.status !== 'success') {
      ctx.error('NeverBounce API error:', redactTextForLog(data.message || data.status));
      return { valid: true, error: data.message || `Unexpected status: ${data.status}`, provider: 'neverbounce' };
    }

    if (data.result == null) {
      // By its fields alone: the answer holds the address
      ctx.error('NeverBounce unexpected response, its fields:', keyNames(data));
      return { valid: true, error: 'Unexpected response format', provider: 'neverbounce' };
    }

    const { valid, status } = parseResult(data.result);

    return {
      valid,
      status,
      subStatus: data.flags?.length ? data.flags.join(',') : null,
      provider: 'neverbounce',
    };
  } catch (e) {
    ctx.error('NeverBounce validation error:', redactTextForLog(e));
    return { valid: true, error: e.message, provider: 'neverbounce' };
  }
}

module.exports = { verify, parseResult };
