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
    inputSchema: {
      type: 'object',
      properties: {
        update: { description: 'Pass true to force recalculation, or an object for specific stat options' },
      },
    },
  },
  {
    name: 'run_cron',
    description: 'Manually trigger a cron job by ID (e.g. "daily", "reset-usage", "marketing-campaigns")',
    role: 'admin',
    method: 'POST',
    path: '/omega/admin/cron',
    annotations: { title: 'Trigger a cron job', readOnlyHint: false, destructiveHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Cron job ID to trigger' },
      },
      required: ['id'],
    },
  },
  {
    name: 'create_backup',
    description: 'Create a Firestore data backup. Optionally filter with a deletion regex.',
    role: 'admin',
    method: 'POST',
    path: '/omega/admin/backup',
    annotations: { title: 'Create a Firestore backup', readOnlyHint: false, destructiveHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        deletionRegex: { type: 'string', description: 'Regex pattern to filter documents for deletion (optional)' },
      },
    },
  },
  {
    name: 'run_hook',
    description: 'Execute a hook or @omega.js/backend cron job by path. Searches: @omega.js/backend internal crons (e.g. "cron/daily/blog-auto-publisher", "cron/daily/reset-usage"), consumer hooks/ directory, and consumer project root. Supports both function exports and class-based hooks.',
    role: 'admin',
    method: 'POST',
    path: '/omega/admin/hook',
    annotations: { title: 'Run hook or cron', readOnlyHint: false, destructiveHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Hook path (e.g. "cron/daily/blog-auto-publisher", "cron/daily/reset-usage", "cron/frequent/marketing-campaigns", or a consumer hook path)' },
      },
      required: ['path'],
    },
  },
  {
    name: 'generate_uuid',
    description: 'Generate a UUID (v4 random or v5 namespace-based)',
    role: 'admin',
    method: 'POST',
    path: '/omega/general/uuid',
    annotations: { title: 'Generate a UUID', readOnlyHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Name for v5 UUID generation' },
        input: { type: 'string', description: 'Input string for v5 UUID' },
        version: { description: 'UUID version (default: "5")', default: '5' },
        namespace: { type: 'string', description: 'UUID namespace' },
      },
    },
  },
  {
    name: 'health_check',
    description: 'Check if the @omega.js/backend server is running and responding',
    role: 'public',
    method: 'GET',
    path: '/omega/health',
    annotations: { title: 'Check server health', readOnlyHint: true },
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
];
