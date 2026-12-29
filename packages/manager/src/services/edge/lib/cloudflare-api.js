/**
 * Cloudflare API client — omega-manager's fetch wrapper, ported verbatim.
 * Token comes from CLOUDFLARE_TOKEN in the `.env` cascade (loaded before services
 * run) or is passed in directly.
 */
const { cloudflareRefusal, refusedCall } = require('@omega.js/config');

const { callText } = require('../../../lib/key-permissions.js');

const CLOUDFLARE_API_BASE = 'https://api.cloudflare.com/client/v4';

/**
 * Whether Cloudflare answered that the thing asked for is not there: HTTP 404, or that
 * number as the error's own code.
 *
 * @param {Error} error - A `makeRequest` rejection
 * @returns {boolean}
 */
function isNotFound(error) {
  return error.status === 404 || Boolean(error.errors?.some((e) => e.code === 404));
}

/**
 * Every item of a list Cloudflare answers in pages. A later page is read only when the
 * first one's result_info says there are more.
 *
 * @param {object} api - The client
 * @param {string} endpoint - The list, its page size in the query when it takes one
 * @returns {Promise<object[]>}
 */
async function listAll(api, endpoint) {
  const { result, result_info: info } = await api.makeRequest(endpoint);
  const items = [...(result || [])];

  for (let page = 2; (page - 1) * info?.per_page < info?.total_count; page += 1) {
    const next = await api.makeRequest(`${endpoint}${endpoint.includes('?') ? '&' : '?'}page=${page}`);
    items.push(...(next.result || []));
  }

  return items;
}

class CloudflareAPI {
  constructor(options = {}) {
    const { env = process.env } = options;
    this.apiToken = options.apiToken || env.CLOUDFLARE_TOKEN;

    if (!this.apiToken) {
      throw new Error('Cloudflare API token not configured. Set CLOUDFLARE_TOKEN in the .env of the brand or its company');
    }
    // Not enumerable: a client that is itself printed must show no env value
    Object.defineProperty(this, 'env', { value: env });

    this.headers = {
      'Authorization': `Bearer ${this.apiToken}`,
      'Content-Type': 'application/json',
    };
  }

  async makeRequest(endpoint, options = {}) {
    const url = `${CLOUDFLARE_API_BASE}${endpoint}`;

    // FormData bodies (worker uploads) must not carry a JSON Content-Type —
    // fetch sets the multipart boundary itself
    const isFormData = options.body instanceof FormData;
    const headers = isFormData
      ? { 'Authorization': `Bearer ${this.apiToken}`, ...options.headers }
      : { ...this.headers, ...options.headers };

    const response = await fetch(url, { ...options, headers });
    const data = await response.json();

    if (!data.success) {
      const error = new Error(`Cloudflare API Error: ${JSON.stringify(data.errors)}`);
      error.status = response.status;
      error.errors = data.errors;

      const said = cloudflareRefusal(response.status, data.errors);
      if (said) refusedCall(error, { key: 'CLOUDFLARE_TOKEN', call: callText(endpoint, options), said, env: this.env });
      throw error;
    }

    return data;
  }

  /**
   * Find a zone by its exact name (null if not found)
   */
  async getZoneByName(domain) {
    const data = await this.makeRequest(`/zones?name=${domain}`);

    if (!data.result || data.result.length === 0) {
      return null;
    }

    return data.result[0];
  }

  /**
   * Have Cloudflare look now whether the registrar points at a pending zone. It changes nothing,
   * since Cloudflare looks by itself too. A free zone may ask for it once an hour.
   */
  async checkActivation(zoneId) {
    return this.makeRequest(`/zones/${zoneId}/activation_check`, { method: 'PUT' });
  }

  /**
   * List every zone on the account
   */
  async getAllZones() {
    return listAll(this, '/zones?per_page=50');
  }
}

module.exports = { CloudflareAPI, isNotFound, listAll };
