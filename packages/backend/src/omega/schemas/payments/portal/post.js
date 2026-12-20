/**
 * Schema: POST /payments/portal
 * Validates billing portal session parameters
 * Its description is also the get_payment_portal MCP tool's (routeInputSchema()).
 */
export default() => ({
  // Where the provider's hosted portal returns the user. Client-settable, so the
  // route accepts it only on one of the brand's own origins and falls back to the
  // brand's account page otherwise.
  returnUrl: { type: 'string', description: 'URL to redirect to after the portal session, on one of the brand\'s own origins; the brand\'s account page otherwise' },
});
