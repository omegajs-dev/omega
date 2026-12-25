/**
 * Ensure the brand's Slapform contact form has the correct settings: its name matches
 * the brand, and it is on. A formId that points at no document is an error, never a new
 * orphan document.
 */
const { ensureDoc } = require('../../../lib/ensure-doc.js');

module.exports = async function ensureForm(context) {
  const { brandConfig, formId } = context;
  const name = `Contact Form - ${brandConfig.brand.name}`;

  return ensureDoc(context, {
    path: `forms/${formId}`,
    label: `the form ${formId} (${name})`,
    desired: { name, settings: { enabled: true } },
    fields: ['name', 'settings.enabled'],
    missing: `form ${formId} not found in Slapform: check forms.providers.slapform.formId (forms are made at https://slapform.com)`,
  });
};
