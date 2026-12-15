/**
 * Framework anti-abuse gate limits (SSOT)
 *
 * Limits on the framework's own public routes, never plan features a brand prices
 * in its `features` catalog. The per-IP signup cap is not here: a brand tunes it
 * with its own config key (`targets.backend.auth.signup.maxPerIpPerDay`).
 *
 * Used by:
 * - routes/marketing/contact/post.js (per-IP subscribe gate)
 * - routes/marketing/email-preferences/post.js (per-user and per-IP toggle gate)
 */
module.exports = {
  // How many marketing-form calls one caller may make in a counting period
  MARKETING_RATE_LIMIT: 5,
};
