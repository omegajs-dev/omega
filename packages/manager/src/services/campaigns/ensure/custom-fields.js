/**
 * Ensure @omega.js/backend's custom fields exist in SendGrid with the right types, through
 * the loop both list providers share (lib/ensure-fields.js).
 *
 * The field list comes from @omega.js/backend's marketing SSOT: its OWN per-provider view of
 * the catalog, the same derivation the backend's contact sync writes through, so what is
 * provisioned here and what is sent there are one list (SendGrid has first/last name built
 * in: its row's nativeFields, left out on both sides).
 */
const { emailProviderForRole } = require('@omega.js/config');
const { fieldsFor } = require('../../../lib/backend-marketing.js');
const { ensureFields } = require('../../../lib/ensure-fields.js');

// @omega.js/backend type → SendGrid field_type
const TYPE_MAP = { text: 'Text', number: 'Number', date: 'Date' };

const SENDGRID_FIELDS = fieldsFor(emailProviderForRole('campaigns').id)
  .map((field) => ({ ...field, type: TYPE_MAP[field.type] }));

module.exports = async function ensureCustomFields(context) {
  const { sendgridApi: api } = context;

  return ensureFields(context, {
    wanted: SENDGRID_FIELDS,
    live: () => api.getCustomFields(),
    sameAs: (field, held) => held.name === field.name,
    typeOf: (held) => held.field_type,
    remove: (held) => api.deleteCustomField(held.id),
    create: (field) => api.createCustomField(field.name, field.type),
  });
};
