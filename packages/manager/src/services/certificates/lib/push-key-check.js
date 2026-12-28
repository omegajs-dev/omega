/**
 * The question to Apple about a push key: does it work for this environment and app? One
 * notification goes to a device address that cannot exist, signed with the key. Apple judges
 * the key before the address, so a complaint about the address says the key was taken.
 */
const { createPushClient } = require('@omega.js/devkit/apns');

// An address no device has
const NO_DEVICE = '0'.repeat(64);

// What Apple's words about a key mean, for the line that says it is refused
const REFUSALS = {
  BadEnvironmentKeyIdInToken: 'it is a key for the other environment',
  InvalidProviderToken: 'it is no push key, or one of another team',
};

/**
 * Ask Apple about a push key. It never throws, and waits as long as one send does.
 *
 * @param {object} options - `key`, the text of the .p8, its `keyId` and the `teamId`
 * @param {string} options.environment - 'sandbox' or 'production'
 * @param {string} options.topic - The bundle ID of an app of the team
 * @param {{ send: Function }} [options.client] - The client of an earlier question about this
 *   key, so this one carries the same signature (default: a new one, at Apple's own address)
 * @returns {Promise<{ works: boolean|null, reason: string|null }>} `works` is null when Apple did not say
 */
async function validateKey({ key, keyId, teamId, environment, topic, client = createPushClient({ keys: { [environment]: { key, keyId, teamId } } }) }) {
  const [{ ok, refused, reason }] = await client.send([
    { device: NO_DEVICE, topic, environment, payload: { aps: { alert: 'omega' } } },
  ]);

  if (ok || refused === 'device') return { works: true, reason: null };

  return { works: refused === 'key' ? false : null, reason };
}

/**
 * What Apple's answer about a key means, in words: a refusal, or no verdict at all.
 *
 * @param {string} file - The key's file, by its name
 * @param {string} environment
 * @param {{ works: boolean|null, reason: string }} answer - validateKey's, of a key that was not taken
 * @returns {string}
 */
function verdictLine(file, environment, { works, reason }) {
  return works === false
    ? `Apple refuses ${file} for ${environment}: ${reason}${REFUSALS[reason] ? `, so ${REFUSALS[reason]}` : ''}`
    : `Apple did not say whether ${file} works for ${environment}: ${reason}`;
}

module.exports = { validateKey, verdictLine };
