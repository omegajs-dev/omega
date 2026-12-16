/**
 * The built-in MCP tools for marketing: campaigns (list, create, update, delete) and contacts (add, remove).
 */
const { CAMPAIGN_TYPES } = require('../../omega/events/cron/helpers/marketing-campaigns.js');

module.exports = [
  // --- Campaigns ---
  {
    name: 'list_campaigns',
    description: 'List marketing campaigns with optional filters by date range, status, and type',
    role: 'admin',
    method: 'GET',
    path: '/omega/marketing/campaign',
    annotations: { title: 'List marketing campaigns', readOnlyHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Get a specific campaign by ID' },
        start: { description: 'Start date filter (ISO string or unix timestamp)' },
        end: { description: 'End date filter (ISO string or unix timestamp)' },
        status: { type: 'string', description: 'Filter by status: pending, sent, failed' },
        type: { type: 'string', description: 'Filter by type: email, push' },
        limit: { type: 'number', description: 'Max results (default: 100)' },
      },
    },
  },
  {
    name: 'create_campaign',
    description: 'Create a marketing campaign (email or push notification). Can be immediate or scheduled.',
    role: 'admin',
    method: 'POST',
    path: '/omega/marketing/campaign',
    annotations: { title: 'Create a marketing campaign', readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Campaign name' },
        subject: { type: 'string', description: 'Email subject line' },
        type: { type: 'string', enum: CAMPAIGN_TYPES, default: 'email', description: 'Campaign type' },
        preheader: { type: 'string', description: 'Email preheader text' },
        template: { type: 'string', description: 'Email template name (card, plain, order, feedback)', default: 'card' },
        data: { type: 'object', description: 'Template data. Content goes in data.content: { title, message (markdown), button: { text, url }, discountCode }' },
        segments: { type: 'array', items: { type: 'string' }, description: 'Target segment keys (e.g. ["subscription_free"])' },
        excludeSegments: { type: 'array', items: { type: 'string' }, description: 'Exclude segment keys' },
        all: { type: 'boolean', description: 'Send to all contacts (overrides segments)' },
        sendAt: { description: 'Schedule time (ISO string or unix timestamp). Omit for immediate.' },
        sender: { type: 'string', description: 'Sender preset name', default: 'marketing' },
        test: { type: 'boolean', description: 'Send as test (to sender only)', default: false },
      },
      required: ['name', 'subject'],
    },
  },
  {
    name: 'update_campaign',
    description: 'Update a pending marketing campaign. Only pending campaigns can be edited.',
    role: 'admin',
    method: 'PUT',
    path: '/omega/marketing/campaign',
    annotations: { title: 'Update a campaign', readOnlyHint: false, destructiveHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Campaign ID to update' },
        name: { type: 'string', description: 'Campaign name' },
        subject: { type: 'string', description: 'Email subject line' },
        preheader: { type: 'string', description: 'Email preheader text' },
        template: { type: 'string', description: 'Email template name' },
        data: { type: 'object', description: 'Template data' },
        segments: { type: 'array', items: { type: 'string' }, description: 'Target segment keys' },
        excludeSegments: { type: 'array', items: { type: 'string' }, description: 'Exclude segment keys' },
        all: { type: 'boolean', description: 'Send to all contacts' },
        sendAt: { description: 'Reschedule time (ISO string or unix timestamp)' },
        sender: { type: 'string', description: 'Sender preset name' },
      },
      required: ['id'],
    },
  },
  {
    name: 'delete_campaign',
    description: 'Delete a pending marketing campaign. Only pending campaigns can be deleted.',
    role: 'admin',
    method: 'DELETE',
    path: '/omega/marketing/campaign',
    annotations: { title: 'Delete a campaign', readOnlyHint: false, destructiveHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Campaign ID to delete' },
      },
      required: ['id'],
    },
  },

  // --- Contacts ---
  {
    name: 'create_contact',
    description: 'Add a marketing contact to email providers (SendGrid/Beehiiv). Admin mode skips reCAPTCHA and allows tags.',
    role: 'admin',
    method: 'POST',
    path: '/omega/marketing/contact',
    annotations: { title: 'Add a marketing contact', readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        email: { type: 'string', description: 'Contact email address' },
        firstName: { type: 'string', description: 'First name' },
        lastName: { type: 'string', description: 'Last name' },
        source: { type: 'string', description: 'Contact source (e.g. "manual", "import")' },
        tags: { type: 'array', items: { type: 'string' }, description: 'Contact tags' },
        skipValidation: { type: 'boolean', description: 'Skip email validation (admin only)', default: false },
      },
      required: ['email'],
    },
  },
  {
    name: 'delete_contact',
    description: 'Remove a marketing contact from email providers and revoke marketing consent.',
    role: 'admin',
    method: 'DELETE',
    path: '/omega/marketing/contact',
    annotations: { title: 'Remove a marketing contact', readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        email: { type: 'string', description: 'Contact email to remove' },
      },
      required: ['email'],
    },
  },
];
