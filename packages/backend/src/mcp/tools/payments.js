/**
 * The built-in MCP tools for payments: list the orders, cancel a subscription, refund a payment, open the billing portal.
 */
module.exports = [
  {
    name: 'list_orders',
    description: 'List every order, newest first, one page at a time: what was bought, by whom (owner), when, for how much, its status and the payment service\'s own ID (resourceId). With id it reads that one order.',
    role: 'admin',
    method: 'GET',
    path: '/omega/payments/orders',
    annotations: { title: 'List orders', readOnlyHint: true },
  },
  {
    name: 'cancel_subscription',
    description: 'Cancel the subscription of the user with this uid at its payment service. A paid one runs to the end of the current billing period. A trial, and one whose payment failed, end at once. The person gets the usual mail.',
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
