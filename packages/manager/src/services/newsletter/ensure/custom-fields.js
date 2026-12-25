/**
 * Ensure @omega.js/backend's custom fields exist on the Beehiiv publication with the
 * right kinds, through the loop both list providers share (lib/ensure-fields.js).
 *
 * The field list comes from @omega.js/backend's marketing SSOT, less the
 * provider row's nativeFields (Beehiiv needs first/last name as custom fields,
 * but tracks country and UTM source natively). Beehiiv matches
 * subscriber values by display name, so fields are diffed by `display`.
 */
const chalk = require('chalk').default;
const { emailProviderForRole } = require('@omega.js/config');
const { fieldsFor } = require('../../../lib/backend-marketing.js');
const { ensureFields } = require('../../../lib/ensure-fields.js');

// @omega.js/backend type → Beehiiv kind
const KIND_MAP = { text: 'string', number: 'integer', date: 'datetime' };

const BEEHIIV_FIELDS = fieldsFor(emailProviderForRole('newsletter').id)
  .map((field) => ({ ...field, type: KIND_MAP[field.type] }));

module.exports = async function ensureCustomFields(context) {
  const { beehiivApi: api, serviceData } = context;

  const { publicationId } = serviceData;
  if (!publicationId) {
    console.log(chalk.dim('      ⊘ No publication yet: nothing to provision fields on'));
    return;
  }

  return ensureFields(context, {
    wanted: BEEHIIV_FIELDS,
    live: () => api.getCustomFields(publicationId),
    sameAs: (field, held) => held.display === field.display,
    typeOf: (held) => held.kind,
    remove: (held) => api.deleteCustomField(publicationId, held.id),
    create: (field) => api.createCustomField(publicationId, field.name, field.display, field.type),
  });
};
