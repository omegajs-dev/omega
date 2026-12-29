/**
 * Schema for POST /admin/emails
 * Each description is also the send_email MCP tool's (routeInputSchema()).
 * Recipients (to, cc, bcc) accept flexible formats:
 * - Email string: "user@example.com"
 * - UID string (no @): "abc123" auto-fetches the user doc from Firestore
 * - Email object: { email: "user@example.com", name: "John" }
 * - Array of any of the above
 *
 * Never declare `html`, `contentHtml` or `trustedContent` here: they are for internal
 * callers only (docs/backend/email-system.md § Internal-only send fields).
 */
export default() => ({
  to: { type: ['array', 'string', 'object'], required: true, description: 'Recipient(s): email string, UID string, {email, name} object, or array of any' },
  cc: { type: ['array', 'string', 'object'], default: [], description: 'CC recipient(s): same formats as "to"' },
  bcc: { type: ['array', 'string', 'object'], default: [], description: 'BCC recipient(s): same formats as "to"' },
  from: { type: 'object', description: 'Sender as { email, name }, overriding the sender preset' },
  replyTo: { type: 'string', description: 'Reply-to address; the sender\'s address when omitted' },
  sender: { type: 'string', description: 'Sender preset name (e.g. "marketing", "support")' },
  subject: { type: 'string', description: 'Email subject line' },
  template: { type: 'string', default: 'card', description: 'Email template name (card, plain, order, feedback)' },
  group: { type: ['number', 'string'], description: 'Unsubscribe group: a group key ("orders", "security", …, resolved from config) or a raw ASM group id' },
  sendAt: { type: ['number', 'string'], description: 'Send time as a unix second, a millisecond count or an ISO 8601 string; omit it or send "now" to send at once. A time more than 71 hours ahead is queued' },
  data: { type: 'object', default: {}, description: 'Template variables / dynamic data' },
  categories: { type: 'array', of: { type: 'string' }, default: [], description: 'Email categories for tracking' },
  copy: { type: 'boolean', default: true, description: 'Copy the brand\'s contact address and its audit addresses (brand.contact.carbonCopy); on unless false' },
});
