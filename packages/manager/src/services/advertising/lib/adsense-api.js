/**
 * Google AdSense Management API v2 client — read-only by design (the API has
 * no site-management writes at all; the `adsense.readonly` scope makes that
 * explicit). Named-method surface over the shared GoogleOAuth2Client so
 * tests can fake it method-for-method.
 *
 * Auth: GOOGLE_CLIENT_ID + GOOGLE_CLIENT_SECRET in the .env; the ONE
 * shared token store (GOOGLE_SCOPES union — one consent covers everything).
 */
const { GoogleOAuth2Client, GOOGLE_SCOPES } = require('../../../lib/google-auth.js');

const ADSENSE_API_BASE = 'https://adsense.googleapis.com/v2';

class GoogleAdsenseAPI {
  constructor(options = {}) {
    const { env = process.env } = options;
    this.auth = new GoogleOAuth2Client({
      clientId: options.clientId || env.GOOGLE_CLIENT_ID,
      clientSecret: options.clientSecret || env.GOOGLE_CLIENT_SECRET,
      tokenStorePath: options.tokenStorePath,
      brandRoot: options.brandRoot,
      companyRoot: options.companyRoot,
      scopes: GOOGLE_SCOPES,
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
