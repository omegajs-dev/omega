/**
 * Schema for POST /admin/cron
 * Its description is also the run_cron MCP tool's (routeInputSchema()).
 */
export default() => ({
  id: { type: 'string', required: true, description: 'Cron job ID to trigger' },
});
