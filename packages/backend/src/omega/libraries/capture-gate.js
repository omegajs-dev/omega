/**
 * The capture gate: whether this run holds back what would reach a real service, an
 * email, a push notification, a marketing provider call or an AI-written post
 * (docs/backend/email-system.md § The testing-mode capture).
 */
const { instanceEnv } = require('./env.js');

/**
 * The ONE gate, read per call and never cached: the test command flips
 * `TEST_EXTENDED_MODE` on a RUNNING emulator. It never fails toward a real delivery.
 *
 * @param {object} ctx - The route/handler context
 * @param {object} [options]
 * @param {object} [options.env] - The env object to read (default the instance's own, the
 *   one the test command's flip lands in; `process.env` for a ctx without an instance)
 * @returns {boolean} True on a testing run without extended mode
 * @throws {Error} When ctx cannot answer `isTesting()`: a fallback would deliver
 */
function isCapturing(ctx, { env = instanceEnv(ctx?.omega) } = {}) {
  if (!ctx || typeof ctx.isTesting !== 'function') {
    throw new Error('ctx has no isTesting(): the capture gate refuses to guess, because guessing wrong reaches a real service');
  }

  return !!ctx.isTesting() && !env.TEST_EXTENDED_MODE;
}

module.exports = { isCapturing };
