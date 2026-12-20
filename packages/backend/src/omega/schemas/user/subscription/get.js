/**
 * Schema for GET /user/subscription
 * Its description is also the get_subscription MCP tool's (routeInputSchema()).
 */
export default({ user }) => ({
  uid: { type: 'string', default: () => user.uid, description: 'User UID to look up (admin only); the authenticated user when omitted' },
});
