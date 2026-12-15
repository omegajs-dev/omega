/**
 * Schema for POST /admin/email
 *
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
  to: { type: ['array', 'string', 'object'], default: [] },
  cc: { type: ['array', 'string', 'object'], default: [] },
  bcc: { type: ['array', 'string', 'object'], default: [] },
  from: { type: 'object' },
  replyTo: { type: 'string' },
  sender: { type: 'string' },
  subject: { type: 'string' },
  template: { type: 'string', default: 'card' },
  group: { type: ['number', 'string'] },
  sendAt: { type: ['number', 'string'] },
  data: { type: 'object', default: {} },
  categories: { type: 'array', default: [] },
  copy: { type: 'boolean' },
});
