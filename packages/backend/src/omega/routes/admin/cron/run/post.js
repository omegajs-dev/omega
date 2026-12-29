import path from 'path';
import { loadHandler } from '../../../../libraries/load-handler.js';
import findNamedFile from '../../lib/named-file.js';

// The framework's own jobs, the only ones an id may name
const JOBS_DIR = path.resolve(import.meta.dirname, '../../../../events/cron');

/**
 * POST /admin/cron/run - Run cron job manually
 * Admin-only endpoint to trigger the framework's cron jobs (id="daily/reset-usage")
 */
export default async ({ ctx, omega, user, data, analytics }) => {

  // Require authentication (allow in dev)
  if (!user.authenticated && ctx.isProduction()) {
    return ctx.respond('Authentication required', { code: 401 });
  }

  // Require admin (allow in dev)
  if (!user.roles.admin && ctx.isProduction()) {
    return ctx.respond('Admin required.', { code: 403 });
  }

  // Check for required parameter
  if (!data.id) {
    return ctx.respond('Missing parameter {id}', { code: 400 });
  }

  ctx.log('Running cron job:', data.id);

  const { found, error } = findNamedFile('Cron job', data.id, { frameworkRoot: JOBS_DIR });

  if (error) {
    return ctx.respond(error.message, { code: error.code });
  }

  // Run the cron job
  const cronHandler = loadHandler(found.path);
  const result = await cronHandler({ ctx, omega, context: {} }).catch(e => e);

  if (result instanceof Error) {
    return ctx.respond(result.message, { code: 500 });
  }

  // Track analytics
  analytics.event('admin/cron/run', { id: data.id });

  return ctx.respond(result || { success: true });
};
