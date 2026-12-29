/**
 * Schema for DELETE /marketing/campaigns
 * Its description is also the delete_campaign MCP tool's (routeInputSchema()).
 */
export default() => ({
  id: { type: 'string', required: true, description: 'Campaign ID to delete' },
});
