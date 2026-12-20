/**
 * Schema for POST /admin/hook
 * Its description is also the run_hook MCP tool's (routeInputSchema()).
 */
export default() => ({
  path: { type: 'string', required: true, description: 'Hook path (e.g. "cron/daily/blog-auto-publisher", "cron/daily/reset-usage", "cron/frequent/marketing-campaigns", or a consumer hook path)' },
});
