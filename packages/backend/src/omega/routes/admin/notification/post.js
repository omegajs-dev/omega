/**
 * POST /admin/notification - Send FCM push notification
 * Admin-only endpoint to send push notifications.
 * Uses shared notification library (also used by marketing-campaigns cron).
 */
import notification from '../../../libraries/notification.js';

export default async ({ ctx, user, data, analytics }) => {
  if (!user.authenticated) {
    return ctx.respond('Authentication required', { code: 401 });
  }
  if (!user.roles.admin) {
    return ctx.respond('Admin required.', { code: 403 });
  }

  // Open objects keep a sent null: a null notification names nothing to send, null filters filter nothing
  const message = data.notification || {};
  const filters = data.filters || {};

  if (!message.title || !message.body) {
    return ctx.respond('Parameters <title> and <body> required', { code: 400 });
  }

  const result = await notification.send(ctx, {
    title: message.title,
    body: message.body,
    icon: message.icon,
    clickAction: message.clickAction
      || message.click_action,
    filters: {
      tags: filters.tags || false,
      owner: filters.owner || null,
      token: filters.token || null,
      limit: filters.limit || null,
    },
  });

  analytics.event('admin/notification', { sent: result.sent });

  return ctx.respond(result);
};
