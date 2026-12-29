/**
 * The built-in MCP tools for messaging: a transactional email and a push notification.
 */
module.exports = [
  {
    name: 'send_email',
    description: 'Send a transactional email via SendGrid. Recipients can be email strings, UIDs (auto-resolves from Firestore), or {email, name} objects.',
    role: 'admin',
    method: 'POST',
    path: '/omega/admin/emails',
    annotations: { title: 'Send a transactional email', readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  },
  {
    name: 'send_notification',
    description: 'Send a push notification via FCM to users or topics',
    role: 'admin',
    method: 'POST',
    path: '/omega/admin/notifications',
    annotations: { title: 'Send a push notification', readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  },
];
