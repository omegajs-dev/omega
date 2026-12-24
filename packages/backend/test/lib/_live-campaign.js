/**
 * What a live campaign leaves at SendGrid, and the clear that takes it away: the campaign named
 * for the live brand, and its helper segments. `[TEST]` alone is no mark, since a person's own
 * test from the admin calendar starts with it too. `_`-prefixed: a helper, never a suite.
 */
const assert = require('node:assert/strict');
const { SPAWN_TIMEOUT } = require('@omega.js/backend/test');
const { isTempSegmentOf } = require('../../dist/omega/libraries/email/constants.js');
const { LIVE_BRAND_ID } = require('./_live-repo.js');

/** The live campaign's name at SendGrid, as the test mode writes it. */
const LIVE_CAMPAIGN = `[TEST] ${LIVE_BRAND_ID}`;

/**
 * Delete every campaign and segment a live case made, however its run ended, and answer once
 * SendGrid lists none. A name that only holds the mark is another's, and stays.
 *
 * @param {object} t - The case.
 * @param {object} [options]
 * @param {object} [options.env] - The env object the key is read from.
 * @returns {Promise<void>}
 * @throws {Error} With no key, or for a call SendGrid refuses, naming it.
 */
async function clearLiveCampaigns(t, { env = process.env } = {}) {
  const key = env.SENDGRID_API_KEY;
  assert.ok(key, 'The live email cases need SENDGRID_API_KEY');

  const ask = async (method, path, body) => {
    const response = await fetch(`https://api.sendgrid.com/v3${path}`, {
      method,
      headers: { 'Authorization': `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
    });

    // A listing may still hold what is already deleted
    if (method === 'DELETE' && response.status === 404) return null;
    assert.ok(response.ok, `SendGrid answered ${response.status} to ${method} ${path}`);

    return method === 'DELETE' ? null : response.json();
  };

  const campaigns = async (page = '') => {
    const { result, _metadata: { next } = {} } = await ask('POST', `/marketing/singlesends/search${page}`, { name: LIVE_BRAND_ID });
    const found = result.filter(({ name }) => name === LIVE_CAMPAIGN).map(({ id }) => `/marketing/singlesends/${id}`);

    return next && result.length ? [...found, ...await campaigns(new URL(next).search)] : found;
  };

  const segments = async () => (await ask('GET', '/marketing/segments/2.0')).results
    .filter(({ name }) => isTempSegmentOf(name, LIVE_BRAND_ID))
    .map(({ id }) => `/marketing/segments/2.0/${id}`);

  // The campaigns first: SendGrid refuses to delete a segment one of them still uses
  for (const listed of [campaigns, segments]) {
    for (const path of await listed()) await ask('DELETE', path);

    await t.waitFor(async () => assert.deepStrictEqual(await listed(), [], 'SendGrid still lists what the clear deleted'), { timeout: SPAWN_TIMEOUT, interval: 1000 });
  }
}

module.exports = { clearLiveCampaigns, LIVE_CAMPAIGN };
