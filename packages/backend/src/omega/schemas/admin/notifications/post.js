/**
 * Schema for POST /admin/notifications
 * Each description is also the send_notification MCP tool's (routeInputSchema()).
 * (The route reads named props only and rebuilds filters explicitly.)
 */
export default() => ({
  notification: {
    type: 'object',
    default: {
      title: 'Notification',
      body: 'Check this out',
    },
    description: 'Notification content: { title, body, icon (image URL), clickAction (URL opened on click) }; title and body are both required when it is sent',
  },
  filters: {
    type: 'object',
    default: {
      tags: false,
      owner: null,
      token: null,
      limit: null,
    },
    description: 'Who receives it: { tags (subscribers holding any of these tags), owner (a user UID), token (one FCM token, sent to alone), limit (max recipients) }; every subscriber when none is set',
  },
});
