/**
 * Schema for POST /admin/hooks/run
 * Its description is also the run_hook MCP tool's (routeInputSchema()).
 */
export default() => ({
  path: { type: 'string', required: true, description: 'Hook path: the brand\'s own hook at that path, else the framework\'s (e.g. "cron/daily/blog-auto-publisher", "cron/daily/reset-usage", "cron/frequent/marketing-campaigns")' },
});
