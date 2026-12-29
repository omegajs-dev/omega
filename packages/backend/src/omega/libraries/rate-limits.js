/**
 * Framework anti-abuse gate limits (SSOT)
 *
 * Limits on the framework's own public routes, never plan features a brand prices
 * in its `features` catalog. The signup cap of a network is not here: a brand tunes it
 * with its own config key (`targets.backend.auth.signup.maxPerIpPerDay`).
 *
 * Used by:
 * - routes/marketing/contacts/post.js (per-network subscribe gate)
 * - routes/marketing/email-preferences/post.js (per-user and per-network toggle gate)
 * - routes/user/confirm-address/post.js (per-user gate of the mailed confirm link)
 */
module.exports = {
  // How many calls one caller may make to each of these routes in a counting period
  MARKETING_RATE_LIMIT: 5,
};
