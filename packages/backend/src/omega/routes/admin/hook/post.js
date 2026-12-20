/**
 * POST /admin/hook - Run a hook or cron job manually
 *
 * The brand target's own file wins (the path itself, then the path under `hooks/`),
 * else the framework's crons and events answer (path="cron/daily/blog-auto-publisher").
 *
 * The file is an ES module through the one handler loader, its default export a
 * function (`export default async ({ ctx, omega, ... }) => {}`) or a class with
 * a `main(ctx)` method (`export default class { main(ctx) {} }`).
 */
import path from 'path';
import { levelFile } from '@omega.js/config';
import { loadHandler } from '../../../libraries/load-handler.js';

// The framework's own events, the ones a hook path may name
const EVENTS_DIR = path.resolve(import.meta.dirname, '../../../events');

export default async ({ ctx, omega, user, data, analytics }) => {

  if (!user.authenticated && ctx.isProduction()) {
    return ctx.respond('Authentication required', { code: 401 });
  }

  if (!user.roles.admin && ctx.isProduction()) {
    return ctx.respond('Admin required.', { code: 403 });
  }

  if (!data.path) {
    return ctx.respond('Missing required parameter: path', { code: 400 });
  }

  ctx.log('Running hook:', data.path);

  let found;

  try {
    found = findHook(omega, data.path);
  } catch (e) {
    // A path that climbs or is absolute is the caller's own mistake
    if (e.code !== 'LEVEL_PATH') {
      throw e;
    }

    return ctx.respond(e.message, { code: 400 });
  }

  if (!found) {
    return ctx.respond(`Hook not found: ${data.path}`, { code: 404 });
  }

  ctx.log(`Running the ${found.level}'s hook file:`, found.path);

  const loaded = loadHook(found.path);

  const hookName = data.path.split('/').pop();
  ctx.setLogPrefix(`hook/${hookName}()`);

  try {
    let result;

    if (loaded.type === 'function') {
      result = await loaded.handler({
        ctx,
        omega,
        context: {},
      });
    } else {
      const instance = loaded.handler;
      instance.omega = omega;
      instance.ctx = ctx;
      instance.context = null;
      result = await instance.main(ctx);
    }

    analytics.event('admin/hook', { path: data.path });

    return ctx.respond(result || { success: true });
  } catch (e) {
    ctx.error(`Hook error: ${e.message}`, e);
    return ctx.respond(e.message, { code: 500 });
  }
};

function findHook(omega, hookPath) {
  const file = `${hookPath.replace(/\.js$/, '')}.js`;

  // No brand root: a hook runs inside the deployed function, where no company folder exists
  return levelFile([file, path.join('hooks', file)], { targetRoot: omega.cwd, frameworkRoot: EVENTS_DIR });
}

function loadHook(file) {
  // A file that is there loads loudly: a CommonJS hook is refused by name
  const mod = loadHandler(file);

  if (!mod.prototype?.main) {
    return { type: 'function', handler: mod };
  }

  return { type: 'class', handler: new mod() };
}
