/**
 * Ensure the account that owns the brand's Slapform form has the plan of
 * forms.providers.slapform.plan (DEFAULTS: Slapform's Grandmaster top tier).
 */
const { ensureOwnerPlan } = require('../../../lib/owner-plan.js');

module.exports = async function ensureUser(context) {
  const { brandConfig, formId } = context;

  return ensureOwnerPlan(context, {
    docPath: `forms/${formId}`,
    label: `form ${formId}`,
    plan: brandConfig.forms?.providers?.slapform?.plan,
    planPath: 'forms.providers.slapform.plan',
  });
};
