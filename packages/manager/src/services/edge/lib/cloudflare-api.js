/**
 * Cloudflare API client — omega-manager's fetch wrapper, ported verbatim.
 * Token comes from CLOUDFLARE_TOKEN in the `.env` cascade (loaded before services
 * run) or is passed in directly.
 */

const CLOUDFLARE_API_BASE = 'https://api.cloudflare.com/client/v4';

/**
 * Whether a request failed for a permission the token lacks: Cloudflare
 * answers that with HTTP 403, or error code 10000.
 *
 * @param {Error} error - A `makeRequest` rejection
 * @returns {boolean}
 */
function isForbidden(error) {
  return error.status === 403 || error.errors?.some((e) => e.code === 10000);
}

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
   * List every zone on the account
   */
  async getAllZones() {
    return listAll(this, '/zones?per_page=50');
  }
}

module.exports = { CloudflareAPI, isForbidden, isNotFound, listAll };
