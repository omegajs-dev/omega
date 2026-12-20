/**
 * Schema for GET /admin/stats
 * Its description is also the get_stats MCP tool's (routeInputSchema()).
 */
export default() => ({
  update: { type: 'boolean', default: false, description: 'true recalculates every stat (users, subscriptions, notifications, online users) before answering' },
});
