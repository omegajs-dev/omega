/**
 * Config-DERIVED values, handed to consumer code on the runtime config object
 * as `config.resolved.*`.
 *
 * A brand target cannot name the PRIVATE @omega.js/config package itself, and a copy
 * of a derivation drifts from the real merge rules, so brands read the finished
 * value here. Every derivation stays in @omega.js/config; this module only names
 * the group and the values in it.
 */
const { getAtPath, sourceRepo } = require('@omega.js/config');

/**
 * Build the `resolved` group for a composed config.
 *
 * @param {object} config - The composed omega config (brand + backend target layers).
 * @returns {{ github: { owner: string, name: string, slug: string }|null }} Derived values; `github` is null when the config names no owner (or no brand id).
 */
function resolvedConfigValues(config) {
  return {
    // The brand's SOURCE repo, where the site's content lives, so it is the repo the
    // CMS routes commit to. `.slug` is the "owner/name" every GitHub API call wants.
    // Null when the config names no owner; the routes' guards say so.
    github: sourceRepo(config),
  };
}

/**
 * A limit of the backend's own, read off the resolved config. Its default stands in the
 * schema, so a loaded config always has the number, and one without it was never loaded.
 *
 * @param {object} config - The resolved config (`omega.config`).
 * @param {string} path - Where it stands, e.g. `usage.signedOut.maxPerDay`.
 * @returns {number} A whole number over 0.
 * @throws {Error} On any other value: a limit is never guessed.
 */
function resolvedLimit(config, path) {
  const limit = getAtPath(config, path);

  if (!Number.isInteger(limit) || limit < 1) {
    throw new Error(`[@omega.js/backend:config] ${path} must resolve to a positive integer, got ${JSON.stringify(limit)}; the config was not loaded through @omega.js/config`);
  }

  return limit;
}

module.exports = { resolvedConfigValues, resolvedLimit };
