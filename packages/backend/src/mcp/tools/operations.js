/**
 * The built-in MCP tools for running the backend: stats, a cron job, a backup, a hook, a UUID and the health check.
 */
module.exports = [
  {
    name: 'get_stats',
    description: 'Get system statistics (user counts, subscription metrics, etc.)',
    role: 'admin',
    method: 'GET',
    path: '/omega/admin/stats',
    annotations: { title: 'Get system statistics', readOnlyHint: true },
  },
  {
    name: 'run_cron',
    description: 'Manually trigger one of the framework\'s cron jobs by ID (e.g. "daily", "daily/reset-usage", "frequent/marketing-campaigns")',
    role: 'admin',
    method: 'POST',
    path: '/omega/admin/cron/run',
    annotations: { title: 'Trigger a cron job', readOnlyHint: false, destructiveHint: false },
  },
  {
    name: 'create_backup',
    description: 'Create a Firestore data backup.',
    role: 'admin',
    method: 'POST',
    path: '/omega/admin/backups',
    annotations: { title: 'Create a Firestore backup', readOnlyHint: false, destructiveHint: false },
  },
  {
    name: 'run_hook',
    description: 'Execute a hook or @omega.js/backend cron job by path. The brand\'s own hook at that path wins (its project root, then its hooks/ directory), else the framework\'s job runs (e.g. "cron/daily/blog-auto-publisher", "cron/daily/reset-usage"). Supports both function exports and class-based hooks.',
    role: 'admin',
    method: 'POST',
    path: '/omega/admin/hooks/run',
    annotations: { title: 'Run hook or cron', readOnlyHint: false, destructiveHint: false },
  },
  {
    name: 'generate_uuid',
    description: 'Generate a UUID (v4 random or v5 namespace-based)',
    role: 'admin',
    method: 'POST',
    path: '/omega/uuids',
    annotations: { title: 'Generate a UUID', readOnlyHint: true },
  },
  {
    name: 'health_check',
    description: 'Check if the @omega.js/backend server is running and responding',
    role: 'public',
    method: 'GET',
    path: '/omega/health',
    annotations: { title: 'Check server health', readOnlyHint: true },
  },
];
