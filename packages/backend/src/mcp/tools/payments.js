/**
 * The built-in MCP tools for payments: cancel a subscription, refund a payment, open the billing portal.
 */
module.exports = [
  {
    name: 'cancel_subscription',
    description: 'Cancel a subscription at the end of the current billing period. Requires the authenticated user to have an active subscription.',
    role: 'admin',
    method: 'POST',
    path: '/omega/payments/cancel',
    annotations: { title: 'Cancel a subscription', readOnlyHint: false, destructiveHint: true },
  },
  {
    name: 'refund_payment',
    description: 'Process a refund for a subscription. Immediately cancels and refunds the latest payment.',
    role: 'admin',
    method: 'POST',
    path: '/omega/payments/refund',
    annotations: { title: 'Refund a payment', readOnlyHint: false, destructiveHint: true },
  },
  {
    name: 'get_payment_portal',
    description: 'Generate a Stripe Billing Portal link for the authenticated user to manage their subscription.',
    role: 'admin',
    method: 'POST',
    path: '/omega/payments/portal',
    annotations: { title: 'Get payment portal link', readOnlyHint: true, openWorldHint: true },
  },
];
