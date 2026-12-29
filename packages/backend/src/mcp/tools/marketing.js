/**
 * The built-in MCP tools for marketing: campaigns (list, create, update, delete) and contacts (look up, add, remove).
 */
module.exports = [
  // --- Campaigns ---
  {
    name: 'list_campaigns',
    description: 'List marketing campaigns with optional filters by date range, status, and type',
    role: 'admin',
    method: 'GET',
    path: '/omega/marketing/campaigns',
    annotations: { title: 'List marketing campaigns', readOnlyHint: true },
  },
  {
    name: 'create_campaign',
    description: 'Create a marketing campaign (email or push notification). Can be immediate or scheduled.',
    role: 'admin',
    method: 'POST',
    path: '/omega/marketing/campaigns',
    annotations: { title: 'Create a marketing campaign', readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  },
  {
    name: 'update_campaign',
    description: 'Update a pending marketing campaign. Only pending campaigns can be edited. Only the fields sent change: an empty string clears a text field, an empty list a list field, and an empty object or null an object field (recurrence: null makes the campaign a one-off); name, subject, type and sendAt cannot be cleared.',
    role: 'admin',
    method: 'PUT',
    path: '/omega/marketing/campaigns',
    annotations: { title: 'Update a campaign', readOnlyHint: false, destructiveHint: false },
  },
  {
    name: 'delete_campaign',
    description: 'Delete a pending marketing campaign. Only pending campaigns can be deleted.',
    role: 'admin',
    method: 'DELETE',
    path: '/omega/marketing/campaigns',
    annotations: { title: 'Delete a campaign', readOnlyHint: false, destructiveHint: true },
  },

  // --- Contacts ---
  {
    name: 'get_contact',
    description: 'Look up an email address on the mailing lists (SendGrid/Beehiiv): whether each lists it, the account behind it (uid), and whether that account agreed to marketing mail.',
    role: 'admin',
    method: 'GET',
    path: '/omega/marketing/contacts',
    annotations: { title: 'Look up a marketing contact', readOnlyHint: true, openWorldHint: true },
  },
  {
    name: 'create_contact',
    description: 'Add a marketing contact to email providers (SendGrid/Beehiiv). Admin mode skips reCAPTCHA and allows tags.',
    role: 'admin',
    method: 'POST',
    path: '/omega/marketing/contacts',
    annotations: { title: 'Add a marketing contact', readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  },
  {
    name: 'delete_contact',
    description: 'Remove a marketing contact from email providers and revoke marketing consent.',
    role: 'admin',
    method: 'DELETE',
    path: '/omega/marketing/contacts',
    annotations: { title: 'Remove a marketing contact', readOnlyHint: false, destructiveHint: true, openWorldHint: true },
  },
];
