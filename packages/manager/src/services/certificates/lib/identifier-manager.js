/**
 * Bundle ID CRUD + capability management against the App Store Connect
 * API. Apple's `platform` field on the bundle ID record is decorative — a
 * single IOS-platform bundle ID works for all Apple platforms; the
 * provisioning profile's profileType selects the actual platform.
 */
const { API_BASE } = require('./apple-api.js');

/**
 * List all bundle IDs (paginated).
 */
async function listBundleIds(client) {
  return client.paginate(`${API_BASE}/bundleIds?limit=200`);
}

/**
 * List the capabilities currently enabled on a bundle ID.
 */
async function listBundleIdCapabilities(client, bundleIdId) {
  return client.paginate(`${API_BASE}/bundleIds/${bundleIdId}/bundleIdCapabilities`);
}

/**
 * Create a bundle ID.
 *
 * @returns {Promise<object>} Apple's record of it
 */
async function createBundleId(client, identifier, name, platform = 'IOS') {
  const data = await client.request(`${API_BASE}/bundleIds`, {
    method: 'POST',
    body: JSON.stringify({
      data: {
        type: 'bundleIds',
        attributes: { identifier, name, platform },
      },
    }),
  });
  return data.data;
}

/**
 * Enable one capability on a bundle ID.
 *
 * APPLE_ID_AUTH (Sign in with Apple) requires a `settings` block marking
 * the app as the primary consent app: Apple rejects it otherwise.
 *
 * @param {object} client - The App Store Connect client
 * @param {string} id - Apple's own id of the bundle ID
 * @param {string} capability - Apple's capability type
 */
async function enableCapability(client, id, capability) {
  const attributes = { capabilityType: capability };
  if (capability === 'APPLE_ID_AUTH') {
    attributes.settings = [
      {
        key: 'APPLE_ID_AUTH_APP_CONSENT',
        options: [{ key: 'PRIMARY_APP_CONSENT', enabled: true }],
      },
    ];
  }

  return client.request(`${API_BASE}/bundleIdCapabilities`, {
    method: 'POST',
    body: JSON.stringify({
      data: {
        type: 'bundleIdCapabilities',
        attributes,
        relationships: {
          bundleId: { data: { type: 'bundleIds', id } },
        },
      },
    }),
  });
}

/**
 * Find an existing bundle ID matching `identifier` (case-sensitive).
 */
function findBundleId(existingBundleIds, identifier) {
  return existingBundleIds.find((b) => b.attributes.identifier === identifier) || null;
}

module.exports = {
  listBundleIds,
  listBundleIdCapabilities,
  createBundleId,
  enableCapability,
  findBundleId,
};
