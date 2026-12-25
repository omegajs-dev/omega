/**
 * Ensure the account that owns the brand's Replyify agent has the plan of
 * inbound.email.providers.replyify.plan (DEFAULTS: Replyify's Max top tier).
 */
const { ensureOwnerPlan } = require('../../../lib/owner-plan.js');

module.exports = async function ensureUser(context) {
  const { brandConfig, agentId } = context;

  return ensureOwnerPlan(context, {
    docPath: `agents/${agentId}`,
    label: `agent ${agentId}`,
    plan: brandConfig.inbound?.email?.providers?.replyify?.plan,
    planPath: 'inbound.email.providers.replyify.plan',
  });
};
