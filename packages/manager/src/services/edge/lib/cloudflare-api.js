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
   * List every zone on the account (paginated)
   */
  async getAllZones() {
    const zones = [];
    let page = 1;
    const perPage = 50;

    while (true) {
      const data = await this.makeRequest(`/zones?page=${page}&per_page=${perPage}`);

      if (!data.result || data.result.length === 0) {
        break;
      }

      zones.push(...data.result);

      if (data.result.length < perPage) {
        break;
      }

      page++;
    }

    return zones;
  }
}

module.exports = { CloudflareAPI, isForbidden };
