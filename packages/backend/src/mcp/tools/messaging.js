/**
 * The built-in MCP tools for messaging: a transactional email and a push notification.
 */
module.exports = [
  {
    name: 'send_email',
    description: 'Send a transactional email via SendGrid. Recipients can be email strings, UIDs (auto-resolves from Firestore), or {email, name} objects.',
    role: 'admin',
    method: 'POST',
    path: '/omega/admin/email',
    annotations: { title: 'Send a transactional email', readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        to: { description: 'Recipient(s): email string, UID string, {email, name} object, or array of any' },
        cc: { description: 'CC recipient(s): same formats as "to"' },
        bcc: { description: 'BCC recipient(s): same formats as "to"' },
        subject: { type: 'string', description: 'Email subject line' },
        template: { type: 'string', description: 'SendGrid template ID or name' },
        data: { type: 'object', description: 'Template variables / dynamic data' },
        sender: { type: 'string', description: 'Sender preset name (e.g. "marketing", "support")' },
        group: { description: 'Unsubscribe group: a group key ("orders", "security", …, resolved from config) or a raw ASM group id' },
        categories: { type: 'array', items: { type: 'string' }, description: 'Email categories for tracking' },
      },
      required: ['to'],
    },
  },
  {
    name: 'send_notification',
    description: 'Send a push notification via FCM to users or topics',
    role: 'admin',
    method: 'POST',
    path: '/omega/admin/notification',
    annotations: { title: 'Send a push notification', readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        notification: {
          type: 'object',
          description: 'Notification content',
          properties: {
            title: { type: 'string', description: 'Notification title' },
            body: { type: 'string', description: 'Notification body text' },
          },
          required: ['title', 'body'],
        },
        filters: {
          type: 'object',
          description: 'Targeting filters',
          properties: {
            tags: { description: 'Filter by tags' },
            owner: { type: 'string', description: 'Target specific user UID' },
            token: { type: 'string', description: 'Target specific FCM token' },
            limit: { type: 'number', description: 'Max recipients' },
          },
        },
      },
      required: ['notification'],
    },
  },
];
