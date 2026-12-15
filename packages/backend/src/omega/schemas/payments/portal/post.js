/**
 * Schema: POST /payments/portal
 * Validates billing portal session parameters
 */
export default() => ({
  // Where the provider's hosted portal returns the user. Client-settable, so the
  // route accepts it only on one of the brand's own origins and falls back to the
  // brand's account page otherwise.
  returnUrl: { type: 'string', default: null },
});
