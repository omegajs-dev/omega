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
    inputSchema: {
      type: 'object',
      properties: {
        reason: { type: 'string', description: 'Cancellation reason' },
        feedback: { type: 'string', description: 'Additional feedback' },
        confirmed: { type: 'boolean', description: 'Must be true to confirm cancellation' },
      },
      required: ['confirmed'],
    },
  },
  {
    name: 'refund_payment',
    description: 'Process a refund for a subscription. Immediately cancels and refunds the latest payment.',
    role: 'admin',
    method: 'POST',
    path: '/omega/payments/refund',
    annotations: { title: 'Refund a payment', readOnlyHint: false, destructiveHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        reason: { type: 'string', description: 'Refund reason (required)' },
        feedback: { type: 'string', description: 'Additional feedback' },
        confirmed: { type: 'boolean', description: 'Must be true to confirm refund' },
      },
      required: ['reason', 'confirmed'],
    },
  },
  {
    name: 'get_payment_portal',
    description: 'Generate a Stripe Billing Portal link for the authenticated user to manage their subscription.',
    role: 'admin',
    method: 'POST',
    path: '/omega/payments/portal',
    annotations: { title: 'Get payment portal link', readOnlyHint: true, openWorldHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        returnUrl: { type: 'string', description: 'URL to redirect to after the portal session' },
      },
    },
  },
];
