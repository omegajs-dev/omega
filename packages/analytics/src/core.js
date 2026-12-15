/**
 * core: the ONE place GA4 Measurement Protocol semantics live. Pure functions with no
 * DOM, storage or transport, shared by every surface. CJS on purpose: desktop's main
 * process require()s it, and the ESM browser module imports it with standard interop.
 *
 *   deviceId  = the host's stored id, its seed strategy, or a fresh uuidv4
 *   client_id = uuidv5(deviceId, namespace), the same device+surface, same GA client
 *   namespace = uuidv5(projectId, uuidv5.URL)
 *   user_id   = uuidv5(firebaseUid, namespace), the same human on every surface
 * A raw uid never leaves the machine: without a namespace the user_id stays null.
 * The device id per surface: docs/shared/analytics.md § The device id every `client_id` starts from.
 */

const { v4: uuidv4, v5: uuidv5 } = require('uuid');

const GA_ENDPOINT = 'https://www.google-analytics.com/mp/collect';

/**
 * The stable per-install device id every surface's client_id is hashed from. The walk
 * is stored → seed → uuidv4: storage wins so the id survives a seed that changes (a NIC
 * swap, a VPN), and the seed gives a wiped install its old id back.
 * @param {object} deps - The host's world.
 * @param {function(): string|null} deps.get - Read the persisted id.
 * @param {function(string): void} deps.set - Persist a freshly derived id.
 * @param {function(): string|null} [deps.seed] - Asked only when nothing is stored.
 * @returns {string} The raw device id, hashed with `deriveClientId` before it is sent.
 */
function deriveDeviceId(deps) {
  if (typeof deps?.get !== 'function' || typeof deps?.set !== 'function') {
    throw new Error('deriveDeviceId requires get and set deps');
  }

  const stored = deps.get();

  if (stored) {
    return stored;
  }

  const deviceId = (deps.seed ? deps.seed() : null) || uuidv4();

  deps.set(deviceId);

  return deviceId;
}

/** uuidv5 namespace for a project — null in, null out. */
function deriveNamespace(projectId) {
  return projectId ? uuidv5(String(projectId), uuidv5.URL) : null;
}

/** Stable GA client_id: hashed into the namespace when one exists. */
function deriveClientId(deviceId, namespace) {
  return namespace ? uuidv5(String(deviceId), namespace) : deviceId;
}

/** GA user_id from a raw uid — no namespace → null (raw uids never ship). */
function deriveUserId(uid, namespace) {
  return (uid && namespace) ? uuidv5(String(uid), namespace) : null;
}

/** GA4 event names: letters/digits/underscore, ≤40 chars, no edge underscores. */
function normalizeEventName(name) {
  if (!name || typeof name !== 'string') {
    return null;
  }

  return name
    .replace(/[^a-zA-Z0-9_]/g, '_')
    .replace(/^_+|_+$/g, '')
    .replace(/_+/g, '_')
    .slice(0, 40);
}

/** GA4 user_properties wrapping: { plan: 'pro' } → { plan: { value: 'pro' } }. */
function wrapUserProperties(properties = {}) {
  const wrapped = {};
  for (const [key, value] of Object.entries(properties)) {
    wrapped[key] = { value };
  }
  return wrapped;
}

/** Measurement Protocol collect URL. */
function buildCollectUrl(measurementId, secret) {
  return `${GA_ENDPOINT}?measurement_id=${encodeURIComponent(measurementId)}&api_secret=${encodeURIComponent(secret)}`;
}

/**
 * Measurement Protocol payload. userId/userProperties are omitted when
 * empty — GA rejects nulls, and an empty user_properties block is noise.
 */
function buildPayload({ clientId, userId = null, userProperties = {}, eventName, params = {} }) {
  return {
    client_id: clientId,
    ...(userId ? { user_id: userId } : {}),
    ...(Object.keys(userProperties).length ? { user_properties: userProperties } : {}),
    events: [{
      name: eventName,
      params,
    }],
  };
}

module.exports = {
  GA_ENDPOINT,
  deriveDeviceId,
  deriveNamespace,
  deriveClientId,
  deriveUserId,
  normalizeEventName,
  wrapUserProperties,
  buildCollectUrl,
  buildPayload,
};
