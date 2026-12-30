/**
 * Schema for PUT /marketing/campaigns
 * All fields optional except id. The route writes only the fields the request
 * sent: an empty value removes the stored key, a field it does not send is kept.
 * Each description is also the update_campaign MCP tool's (routeInputSchema()).
 */
import { CAMPAIGN_TYPES } from '../../../events/cron/helpers/marketing-campaigns.js';

export default() => ({
  id: { type: 'string', required: true, description: 'Campaign ID to update' },
  type: { type: 'string', enum: CAMPAIGN_TYPES, description: 'Campaign type' },

  // Content
  name: { type: 'string', description: 'Campaign name' },
  subject: { type: 'string', description: 'Email subject line, or the push notification title' },
  preheader: { type: 'string', description: 'Email preheader text' },
  template: { type: 'string', description: 'Email template name (card, plain, order, feedback)' },
  data: { type: 'object', description: 'Template data, entered key by key. Content goes in data.content: { title, message (markdown), button: { text, url }, discountCode }' },

  // Push
  icon: { type: 'string', description: 'Push notification icon URL' },
  clickAction: { type: 'string', description: 'Push notification click URL' },
  filters: { type: 'object', description: 'Push audience filters, entered key by key: { tags, owner, limit }' },

  // Targeting
  lists: { type: 'array', description: 'Provider list ids to send to when no segment is given' },
  segments: { type: 'array', of: { type: 'string' }, description: 'Target segment keys (e.g. ["subscription_free"])' },
  excludeSegments: { type: 'array', of: { type: 'string' }, description: 'Exclude segment keys' },
  all: { type: 'boolean', description: 'Send to all contacts (overrides segments)' },

  // Scheduling
  sendAt: { type: ['string', 'number'], description: 'Reschedule time (ISO string or unix timestamp)' },
  recurrence: { type: 'object', description: 'Replaces the recurrence whole: { pattern: daily | weekly | monthly | monthly-weekday | quarterly | yearly, hour, minute?, day?, nth? }. monthly-weekday requires day (0 to 6, 0 is Sunday) and hour (0 to 23, UTC); null makes the campaign a one-off' },

  // UTM
  utm: { type: 'object', description: 'UTM values for the campaign links, entered key by key: { utm_source, utm_medium, utm_campaign, utm_term, utm_content }' },

  // Config
  test: { type: 'boolean', description: 'An email goes to the brand\'s own address alone (brand.contact.email), a push to the admin who saved it' },
  sender: { type: 'string', description: 'Sender preset name' },
  providers: { type: 'array', description: 'Email roles to send through (["campaigns"], ["newsletter"]); an empty list sends through campaigns alone' },
  group: { type: 'string', description: 'Unsubscribe group key' },
  categories: { type: 'array', description: 'Provider categories the send is tagged with' },
});
