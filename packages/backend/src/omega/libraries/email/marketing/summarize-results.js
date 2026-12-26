/**
 * What a contact call answered, as a log line may carry it. Apart from index.js, so a route
 * or an event that only logs an answer loads no mail library.
 */

/**
 * A results object as one line: which provider answered and how, or what held the contact
 * back. Never a payload: each one can carry the address.
 *
 * @param {object} results - Provider key → that provider's own result payload, or `{ blocked }`.
 * @returns {string} e.g. `campaigns=ok newsletter=failed`.
 */
function summarizeResults(results) {
  if (results.blocked) {
    return `blocked (${results.blocked})`;
  }

  const entries = Object.entries(results);

  if (!entries.length) {
    return 'no provider asked';
  }

  return entries.map(([provider, result]) => `${provider}=${result?.success ? 'ok' : 'failed'}`).join(' ');
}

/**
 * The providers that failed a contact call.
 *
 * @param {object} results - What summarizeResults() takes
 * @returns {{ roles: string[], error: string }|null} The role of each, and their own words, which can
 *   quote the address; null when none failed
 */
function failedProviders(results) {
  const roles = Object.keys(results).filter((role) => results[role].success === false);

  return roles.length ? { roles, error: roles.map((role) => results[role].error).join('; ') } : null;
}

module.exports = { summarizeResults, failedProviders };
