/**
 * The question to the brand's live backend whether it holds the edge key and got it with this
 * very request: the `rules-request-headers` step asks it before it writes the zone's rule, and
 * the testing service checks the pair by it. The health route says it to an admin alone, and a
 * backend that turns the request away for want of the key says it to everybody.
 */
const { apiAddress } = require('@omega.js/config');
const { functionApiAddress } = require('@omega.js/config/api-address');
const { EDGE_KEY_HEADER, WRONG_ADDRESS } = require('@omega.js/config/edge-key');
const { isPlainObject } = require('@omega.js/config/merge');
const { isThroughCloudflare } = require('../../../lib/verify-live.js');

// Mirrors @omega.js/backend: the API sits at apiAddress (api.<host> on an owned
// host, the project's omega_api functions url on a default Pages host) and
// mounts its routes under /omega (packages/backend route prefix)
const API_HEALTH_PATH = '/omega/health';

const FETCH_HEADERS = {
  'Cache-Control': 'no-cache, no-store, must-revalidate',
  'Pragma': 'no-cache',
  'User-Agent': 'OmegaManager/1.0 HealthCheck',
};

const TIMEOUT_SECONDS = 10;

/** What went wrong with a question, null for an address that does not exist. */
function problemOf(error) {
  const code = error.cause?.code || error.code;

  if (code === 'ENOTFOUND') return null;
  if (error.name === 'TimeoutError') return `no answer in ${TIMEOUT_SECONDS} seconds`;
  if (error instanceof SyntaxError) return 'a page that is no answer of omega';
  return `no connection: ${code || error.message}`;
}

/**
 * Whether the live backend turned a request away because it brought no key that fits. Any
 * other 403, such as one of Cloudflare's, opens with other words.
 *
 * @param {Response} response - Its body is read when it is a 403
 * @returns {Promise<boolean>}
 */
async function isWrongAddress(response) {
  return response.status === 403 && (await response.text()).startsWith(WRONG_ADDRESS);
}

/**
 * Ask one address about the edge key, once.
 *
 * @param {string} api - The API's address
 * @param {{ env?: object, fetch?: Function }} options - The run's own
 * @param {object} [headers] - Headers beside the admin key
 * @returns {Promise<object>} As readLiveKey answers
 */
async function ask(api, { env = process.env, fetch = globalThis.fetch }, headers) {
  try {
    // Never on to another address: the admin key goes to this one alone
    const response = await fetch(`${api}${API_HEALTH_PATH}`, {
      headers: { ...FETCH_HEADERS, 'omega-admin-key': env.OMEGA_ADMIN_KEY || '', ...headers },
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_SECONDS * 1000),
    });

    if (await isWrongAddress(response)) {
      return { answered: true, edgeKey: 'missing', throughCloudflare: isThroughCloudflare(response) };
    }

    if (response.status !== 200) {
      return { answered: false, problem: response.status === 404 ? null : `HTTP ${response.status}` };
    }

    const health = await response.json();
    if (!isPlainObject(health)) throw new SyntaxError('no object');

    return { answered: true, edgeKey: health.edgeKey, throughCloudflare: isThroughCloudflare(response) };
  } catch (error) {
    return { answered: false, problem: problemOf(error) };
  }
}

/**
 * Ask the live backend about the edge key, at the brand's own API address.
 *
 * @param {object} context - Handler context: `brandConfig`, and `options` with the run's `env` and `fetch`
 * @returns {Promise<{ answered: boolean, edgeKey?: string, throughCloudflare?: boolean, problem?: string|null }>}
 *   With an answer, `edgeKey` is 'none', 'missing' or 'valid', and undefined from a backend that
 *   does not tell: an older one, or one with another admin key. With none, `problem` says what
 *   came instead, and is null when no backend is live: a 404, or an address that does not exist
 */
function readLiveKey({ brandConfig, options = {} }) {
  return ask(apiAddress(brandConfig.brand?.url, brandConfig.cloud?.config?.projectId), options);
}

/**
 * Ask the live backend about one key, with that key on the request. It is asked at the
 * function's own address: at the brand's, Cloudflare puts the key it sends now in its place.
 *
 * @param {object} context - As readLiveKey takes it
 * @param {string} key - The key
 * @returns {Promise<object>} As readLiveKey answers: 'valid' from a backend that holds the key
 */
function askAboutKey({ brandConfig, options = {} }, key) {
  return ask(functionApiAddress(brandConfig.cloud?.config?.projectId), options, { [EDGE_KEY_HEADER]: key });
}

/**
 * Whether no backend is live yet: Google has none at the function's own address, and nothing
 * answers at the brand's.
 *
 * @param {object} context - As readLiveKey takes it
 * @returns {Promise<boolean>} False too while nobody can say
 */
async function isNothingLive(context) {
  const { brandConfig, options = {} } = context;
  const own = await ask(functionApiAddress(brandConfig.cloud?.config?.projectId), options);
  if (own.answered || own.problem) return false;

  const { answered } = await readLiveKey(context);
  return !answered;
}

module.exports = { API_HEALTH_PATH, FETCH_HEADERS, isWrongAddress, readLiveKey, askAboutKey, isNothingLive };
