/**
 * Schema for POST /admin/cron/run
 * Its description is also the run_cron MCP tool's (routeInputSchema()).
 */
export default() => ({
  id: { type: 'string', required: true, description: 'Cron job ID: one of the framework\'s schedules, or one job in it (e.g. "daily", "daily/reset-usage", "frequent/marketing-campaigns")' },
});
