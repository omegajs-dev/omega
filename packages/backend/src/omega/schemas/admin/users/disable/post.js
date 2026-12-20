/**
 * Schema for POST /admin/users/disable
 * Each description is also the set_user_disabled MCP tool's (routeInputSchema()).
 */
export default() => ({
  uid: { type: 'string', required: true, description: 'Target user uid' },
  disabled: { type: 'boolean', default: true, description: 'true to disable, false to re-enable' },
});
