/**
 * Shared utilities for marketing campaign routes.
 */
const _ = require('lodash');
const moment = require('moment');
const { normalizeSendAt } = require('../../../libraries/email/prepare.js');

// Fields that live at the doc level, not inside doc.settings
const DOC_LEVEL_FIELDS = ['id', 'sendAt', 'type', 'recurrence', 'generator', 'recurringId'];

/**
 * Separate settings into doc-level fields and nested settings.
 * A doc-level field the caller did not give is left out, so an edit keeps what is
 * stored; a send time of 'now' is the current second.
 * Returns { docFields, campaignSettings, now }.
 */
function buildCampaignDoc(data) {
  const now = moment();

  const docFields = {
    ...(data.sendAt ? { sendAt: normalizeSendAt(data.sendAt) ?? now.unix() } : {}),
    ...(data.type ? { type: data.type } : {}),
    ...(data.recurrence ? { recurrence: data.recurrence } : {}),
    ...(data.generator ? { generator: data.generator } : {}),
    ...(data.recurringId ? { recurringId: data.recurringId } : {}),
  };

  // Everything else goes into doc.settings — strip empties
  const campaignSettings = _.omitBy(
    _.omit(data, DOC_LEVEL_FIELDS),
    (v) => v === undefined || v === '' || (Array.isArray(v) && !v.length) || (_.isPlainObject(v) && !Object.keys(v).length),
  );

  return { docFields, campaignSettings, now };
}

module.exports = { DOC_LEVEL_FIELDS, buildCampaignDoc };
