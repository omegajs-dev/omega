/**
 * SendGrid v3 API client — marketing (lists, custom fields, segments),
 * unsubscribe groups, verified senders, domain authentication, and the
 * account-global Event Webhook. Named-method surface so tests can fake it
 * method-for-method.
 *
 * Auth: SENDGRID_API_KEY in the brand .env.
 */
const { refusedCall } = require('@omega.js/config');

const { callText } = require('../../../lib/key-permissions.js');

const SENDGRID_API_BASE = 'https://api.sendgrid.com/v3';

class SendGridAPI {
  constructor(options = {}) {
    const { env = process.env } = options;
    this.apiKey = options.apiKey || env.SENDGRID_API_KEY;
    // Not enumerable: a client that is itself printed must show no env value
    Object.defineProperty(this, 'env', { value: env });
  }

  async makeRequest(endpoint, options = {}) {
    const response = await fetch(`${SENDGRID_API_BASE}${endpoint}`, {
      ...options,
      headers: {
        'Authorization': `Bearer ${this.apiKey}`,
        'Content-Type': 'application/json',
        ...options.headers,
      },
    });

    // 204 No Content / 202 Accepted come back bodyless
    if (response.status === 204 || response.status === 202) {
      return null;
    }

    const text = await response.text();
    if (!text && response.ok) {
      return null;
    }

    const data = text ? JSON.parse(text) : {};

    if (!response.ok) {
      const message = data.errors?.map((e) => e.message).join(', ')
        || data.message
        || data.error
        || response.statusText;
      const error = new Error(`SendGrid API error (${response.status}): ${message}`);
      error.status = response.status;
      if (response.status === 403) {
        refusedCall(error, { key: 'SENDGRID_API_KEY', call: callText(endpoint, options), said: message, env: this.env });
      }
      throw error;
    }

    return data;
  }

  /** The scopes this key holds, which SendGrid tells every key. */
  async getScopes() {
    const { scopes } = await this.makeRequest('/scopes');
    return scopes;
  }

  // ========== Marketing lists ==========

  /** All marketing lists (paginated). */
  async getLists() {
    const allLists = [];
    let pageToken = null;

    do {
      const params = new URLSearchParams({ page_size: '100' });
      if (pageToken) {
        params.set('page_token', pageToken);
      }

      const data = await this.makeRequest(`/marketing/lists?${params}`);
      allLists.push(...(data.result || []));
      pageToken = data._metadata?.next;
    } while (pageToken);

    return allLists;
  }

  async getListByName(name) {
    const lists = await this.getLists();
    return lists.find((list) => list.name === name);
  }

  async getList(listId) {
    try {
      return await this.makeRequest(`/marketing/lists/${listId}`);
    } catch (error) {
      if (error.status === 404) {
        return null;
      }
      throw error;
    }
  }

  async createList(name) {
    return this.makeRequest('/marketing/lists', {
      method: 'POST',
      body: JSON.stringify({ name }),
    });
  }

  // ========== Custom fields ==========

  async getCustomFields() {
    const data = await this.makeRequest('/marketing/field_definitions');
    return data.custom_fields || [];
  }

  /** fieldType: 'Text' | 'Number' | 'Date' */
  async createCustomField(name, fieldType) {
    return this.makeRequest('/marketing/field_definitions', {
      method: 'POST',
      body: JSON.stringify({ name, field_type: fieldType }),
    });
  }

  async deleteCustomField(fieldId) {
    await this.makeRequest(`/marketing/field_definitions/${fieldId}`, {
      method: 'DELETE',
    });
  }

  // ========== Segments (v2 API) ==========

  /** All segments (paginated). The list endpoint omits query_dsl — use getSegment for detail. */
  async getSegments() {
    const allSegments = [];
    let pageToken = null;

    do {
      const params = new URLSearchParams({ page_size: '50' });
      if (pageToken) {
        params.set('page_token', pageToken);
      }

      const data = await this.makeRequest(`/marketing/segments/2.0?${params}`);
      allSegments.push(...(data.results || []));
      pageToken = data._metadata?.next;
    } while (pageToken);

    return allSegments;
  }

  async getSegment(segmentId) {
    return this.makeRequest(`/marketing/segments/2.0/${segmentId}`);
  }

  async createSegment(name, queryDsl) {
    return this.makeRequest('/marketing/segments/2.0', {
      method: 'POST',
      body: JSON.stringify({ name, query_dsl: queryDsl }),
    });
  }

  async updateSegment(segmentId, name, queryDsl) {
    return this.makeRequest(`/marketing/segments/2.0/${segmentId}`, {
      method: 'PATCH',
      body: JSON.stringify({ name, query_dsl: queryDsl }),
    });
  }

  async deleteSegment(segmentId) {
    await this.makeRequest(`/marketing/segments/2.0/${segmentId}`, {
      method: 'DELETE',
    });
  }

  // ========== Unsubscribe groups (ASM) ==========

  /** Every unsubscribe group on the ACCOUNT (ids are account-scoped, not brand-scoped). */
  async getUnsubscribeGroups() {
    return this.makeRequest('/asm/groups');
  }

  /** description is recipient-facing — it renders on the preferences page. */
  async createUnsubscribeGroup(name, description) {
    return this.makeRequest('/asm/groups', {
      method: 'POST',
      body: JSON.stringify({ name, description, is_default: false }),
    });
  }

  // ========== Verified senders ==========

  async getVerifiedSenders() {
    const data = await this.makeRequest('/verified_senders');
    return data?.results || [];
  }

  /**
   * Create a verified sender. Auto-verifies when domain authentication is
   * valid (the domain-auth operation runs first for exactly that reason).
   *
   * @param {Object} sender - { nickname, fromEmail, fromName, replyToEmail, replyToName, address }
   *   address: { street, street2, city, state, zip, country } (CAN-SPAM requires it)
   */
  async createVerifiedSender({ nickname, fromEmail, fromName, replyToEmail, replyToName, address }) {
    return this.makeRequest('/verified_senders', {
      method: 'POST',
      body: JSON.stringify({
        nickname,
        from_email: fromEmail,
        from_name: fromName,
        reply_to: replyToEmail,
        reply_to_name: replyToName,
        address: address.street,
        address2: address.street2 || '',
        city: address.city,
        state: address.state,
        zip: address.zip,
        country: address.country,
      }),
    });
  }

  async deleteVerifiedSender(senderId) {
    await this.makeRequest(`/verified_senders/${senderId}`, {
      method: 'DELETE',
    });
  }

  // ========== Domain authentication ==========

  async getAuthenticatedDomains() {
    return this.makeRequest('/whitelabel/domains');
  }

  /** Creates the DKIM/SPF record set (automatic_security → 3 CNAMEs). */
  async authenticateDomain(domain, subdomain = 'emailauth') {
    return this.makeRequest('/whitelabel/domains', {
      method: 'POST',
      body: JSON.stringify({
        domain,
        subdomain,
        automatic_security: true,
        custom_spf: false,
      }),
    });
  }

  // ========== Link branding ==========

  /**
   * Every branded LINK host on the account — the `emailurl.<domain>` CNAME
   * SendGrid rewrites transactional links through. Each entry carries its own
   * `valid`, which is SendGrid's word on whether it has resolved the record
   * (`{ domain, subdomain, valid, dns: { domain_cname, owner_cname } }`).
   */
  async getBrandedLinks() {
    return this.makeRequest('/whitelabel/links');
  }

  /** Creates the branded link record set (two CNAMEs under `<subdomain>.`). */
  async createBrandedLink(domain, subdomain = 'emailurl') {
    return this.makeRequest('/whitelabel/links', {
      method: 'POST',
      body: JSON.stringify({
        domain,
        subdomain,
        default: false,
      }),
    });
  }

  /** Asks SendGrid to check the DNS records for a branded link. */
  async validateBrandedLink(linkId) {
    return this.makeRequest(`/whitelabel/links/${linkId}/validate`, {
      method: 'POST',
    });
  }

  /** Asks SendGrid to check the DNS records for a domain authentication. */
  async validateDomain(domainId) {
    return this.makeRequest(`/whitelabel/domains/${domainId}/validate`, {
      method: 'POST',
    });
  }

  // ========== Event Webhook (account-global) ==========

  async getEventWebhookSettings() {
    return this.makeRequest('/user/webhooks/event/settings');
  }

  async updateEventWebhookSettings(settings) {
    return this.makeRequest('/user/webhooks/event/settings', {
      method: 'PATCH',
      body: JSON.stringify(settings),
    });
  }
}

module.exports = { SendGridAPI };
