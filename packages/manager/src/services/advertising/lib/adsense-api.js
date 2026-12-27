/**
 * Google AdSense Management API v2 client, read-only by design: the API has
 * no site-management writes at all, and the sign-in asks for reading alone.
 * Named-method surface over the shared GoogleOAuth2Client so tests can fake it
 * method-for-method.
 *
 * Auth: GOOGLE_CLIENT_ID + GOOGLE_CLIENT_SECRET in the .env; the ONE
 * shared token store (one consent covers every service of the manager).
 */
const { GoogleOAuth2Client } = require('../../../lib/google-auth.js');

const ADSENSE_API_BASE = 'https://adsense.googleapis.com/v2';

class GoogleAdsenseAPI {
  constructor(options = {}) {
    const { env = process.env } = options;
    this.auth = new GoogleOAuth2Client({
      service: 'advertising',
      clientId: options.clientId || env.GOOGLE_CLIENT_ID,
      clientSecret: options.clientSecret || env.GOOGLE_CLIENT_SECRET,
      tokenStorePath: options.tokenStorePath,
      brandRoot: options.brandRoot,
      companyRoot: options.companyRoot,
      env,
    });
  }

  async makeRequest(endpoint, options = {}) {
    return this.auth.makeRequest(`${ADSENSE_API_BASE}${endpoint}`, options);
  }

  /** AdSense accounts visible to the authed user (name: 'accounts/pub-…') */
  async listAccounts() {
    const data = await this.makeRequest('/accounts');
    return data.accounts || [];
  }

  /** accountId: 'pub-…' (the accounts/ prefix already stripped) */
  async listSites(accountId) {
    const data = await this.makeRequest(`/accounts/${accountId}/sites`);
    return data.sites || [];
  }
}

module.exports = { GoogleAdsenseAPI };
