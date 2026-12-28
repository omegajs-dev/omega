/**
 * Unified email library: transactional + marketing, reached as `ctx.email` (or
 * `omega.email` outside a request). `send()` is transactional unless `type` is
 * 'marketing'. The whole system: docs/backend/email-system.md.
 */
const Transactional = require('./transactional/index.js');
const Marketing = require('./marketing/index.js');

function Email(ctx) {
  const self = this;

  self.ctx = ctx;
  self.omega = ctx.omega;

  // Compose internal modules
  self._transactional = new Transactional(ctx);
  self._marketing = new Marketing(ctx);

  return self;
}

/**
 * Send an email.
 *
 * @param {object} settings
 * @param {string} [settings.type] - 'transactional' (default) or 'marketing'
 *
 * Transactional settings: { to, subject, template, sender, sendAt, data, ... }
 * Marketing settings: { name, subject, template, sender, segments, lists, sendAt, ... }
 *
 * @returns {object} Result from the appropriate sender
 */
Email.prototype.send = function (settings) {
  const self = this;
  const type = settings.type || 'transactional';

  if (type === 'marketing') {
    return self._marketing.sendCampaign(settings);
  }

  return self._transactional.send(settings);
};

/**
 * Build a transactional email without sending it.
 *
 * @param {object} settings - Same as send() transactional settings
 * @returns {object} SendGrid-ready email object
 */
Email.prototype.build = function (settings) {
  return this._transactional.build(settings);
};

/**
 * Add a new contact to enabled marketing providers (lightweight, no full user doc needed).
 *
 * @param {object} options - { email, firstName, lastName, source, customFields }
 * @returns {{ campaigns?: object, newsletter?: object }}
 */
Email.prototype.add = function (options) {
  return this._marketing.add(options);
};

/**
 * Sync a user's full data to enabled marketing providers.
 *
 * @param {string|object} userDocOrUid - UID string or full user document from Firestore
 * @returns {{ campaigns?: object, newsletter?: object }}
 * @throws {Error} When the document of a uid could not be read
 */
Email.prototype.sync = function (userDocOrUid) {
  return this._marketing.sync(userDocOrUid);
};

/**
 * Remove a contact from all enabled marketing providers.
 *
 * @param {string} email - Email address to remove
 * @param {object} [options] - { uid }: the account behind it, which the lines name
 * @returns {{ campaigns?: object, newsletter?: object }}
 */
Email.prototype.remove = function (email, options) {
  return this._marketing.remove(email, options);
};

/**
 * Whether an address is on this brand's mailing lists.
 *
 * @param {string} email - Email address to look for
 * @param {object} [options] - { uid }: the account behind it, which the lines name
 * @returns {Promise<{ campaigns: object|null, newsletter: object|null }>} See Marketing.find()
 * @throws {Error} When a provider did not answer
 */
Email.prototype.find = function (email, options) {
  return this._marketing.find(email, options);
};

/**
 * Create and optionally schedule a marketing campaign across enabled providers.
 *
 * @param {object} settings - See Marketing.sendCampaign() for full options
 * @returns {{ campaigns?: object, newsletter?: object }}
 */
Email.prototype.sendCampaign = function (settings) {
  return this._marketing.sendCampaign(settings);
};

/**
 * Cancel a scheduled marketing campaign (campaigns role only).
 *
 * @param {string} campaignId - Single Send ID
 * @returns {{ success: boolean, error?: string }}
 */
Email.prototype.cancelCampaign = function (campaignId) {
  return this._marketing.cancelCampaign(campaignId);
};

/**
 * Get a marketing campaign by ID (campaigns role only).
 *
 * @param {string} campaignId - Single Send ID
 * @returns {object|null}
 */
Email.prototype.getCampaign = function (campaignId) {
  return this._marketing.getCampaign(campaignId);
};

/**
 * List marketing campaigns (campaigns role only).
 *
 * @param {object} [options] - { status: 'draft' | 'scheduled' | 'triggered' }
 * @returns {Array<object>}
 */
Email.prototype.listCampaigns = function (options) {
  return this._marketing.listCampaigns(options);
};

module.exports = Email;
