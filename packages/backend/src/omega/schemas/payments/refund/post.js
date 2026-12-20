/**
 * Schema: POST /payments/refund
 * Validates refund parameters for both subjects a refund can have
 * Each description is also the refund_payment MCP tool's (routeInputSchema()).
 */
export default() => ({
  reason: { type: 'string', required: true, description: 'Refund reason' },
  feedback: { type: 'string', description: 'Additional feedback' },
  confirmed: { type: 'boolean', required: true, description: 'Must be true to confirm refund' },
  // The payments-orders id of a ONE-TIME purchase. Present = refund that
  // purchase; absent = refund the caller's subscription.
  orderId: { type: 'string', description: 'The payments-orders id of a one-time purchase to refund; omit it to refund the caller\'s subscription' },
});
