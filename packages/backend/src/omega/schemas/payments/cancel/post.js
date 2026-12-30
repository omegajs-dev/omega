/**
 * Schema: POST /payments/cancel
 * Validates subscription cancellation parameters
 * Each description is also the cancel_subscription MCP tool's (routeInputSchema()).
 */
export default() => ({
  uid: { type: 'string', description: 'Whose plan is cancelled, by their UID (admin only); the authenticated user\'s own when omitted' },
  reason: { type: 'string', description: 'Cancellation reason' },
  feedback: { type: 'string', description: 'Additional feedback' },
  confirmed: { type: 'boolean', required: true, description: 'Must be true to confirm cancellation' },
  // REQUEST to bypass route-level guards (e.g. 24-hour subscription age). Any client
  // can send it; the route honors it only for an admin or outside a real deployment,
  // and ignores it with a warning otherwise.
  skipGuards: { type: 'boolean', default: false, description: 'Bypass the cancellation guards (a subscription younger than 24 hours); honored only for an admin or outside a real deployment' },
});
