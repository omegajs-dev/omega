/**
 * Ensure the account that owns the brand's Chatsy agent has the plan of
 * inbound.chat.providers.chatsy.plan (DEFAULTS: Chatsy's Max top tier).
 */
const { ensureOwnerPlan } = require('../../../lib/owner-plan.js');

module.exports = async function ensureUser(context) {
  const { brandConfig, agentId } = context;

  return ensureOwnerPlan(context, {
    docPath: `agents/${agentId}`,
    label: `agent ${agentId}`,
    plan: brandConfig.inbound?.chat?.providers?.chatsy?.plan,
    planPath: 'inbound.chat.providers.chatsy.plan',
  });
};
