/**
 * Schema for POST /marketing/campaigns
 * Each description is also the create_campaign MCP tool's (routeInputSchema()).
 */
import { CAMPAIGN_TYPES } from '../../../events/cron/helpers/marketing-campaigns.js';

export default() => ({
  // Identity
  id: { type: 'string', default: '', description: 'Campaign ID; omit for a generated one' },
  type: { type: 'string', default: 'email', enum: CAMPAIGN_TYPES, description: 'Campaign type' },

  // Content
  name: { type: 'string', required: true, description: 'Campaign name' },
  subject: { type: 'string', required: true, description: 'Email subject line, or the push notification title' },
  preheader: { type: 'string', default: '', description: 'Email preheader text' },
  template: { type: 'string', default: 'card', description: 'Email template name (card, plain, order, feedback)' },
  data: { type: 'object', default: {}, description: 'Template data. Content goes in data.content: { title, message (markdown), button: { text, url }, discountCode }' },

  // Targeting
  lists: { type: 'array', default: [], description: 'Provider list ids to send to when no segment is given' },
  segments: { type: 'array', of: { type: 'string' }, default: [], description: 'Target segment keys (e.g. ["subscription_free"])' },
  excludeSegments: { type: 'array', of: { type: 'string' }, default: [], description: 'Exclude segment keys' },
  all: { type: 'boolean', default: false, description: 'Send to all contacts (overrides segments)' },

  // Scheduling
  sendAt: { type: ['string', 'number'], default: '', description: 'Schedule time (ISO string or unix timestamp). Omit for immediate.' },
  recurrence: { type: 'object', description: 'Makes the campaign recurring: { pattern: daily | weekly | monthly | monthly-weekday | quarterly | yearly, hour, minute?, day?, nth? }. monthly-weekday requires day (0 to 6, 0 is Sunday) and hour (0 to 23, UTC)' },

  // UTM
  utm: { type: 'object', default: {}, description: 'UTM values for the campaign links: { utm_source, utm_medium, utm_campaign, utm_term, utm_content }' },

  // Lineage
  recurringId: { type: 'string', default: '', description: 'The recurring campaign this one is an occurrence of' },

  // Push
  icon: { type: 'string', default: '', description: 'Push notification icon URL' },
  clickAction: { type: 'string', default: '', description: 'Push notification click URL' },
  filters: { type: 'object', default: {}, description: 'Push audience filters: { tags, owner, limit }' },

  // Config
  test: { type: 'boolean', default: false, description: 'An email goes to the brand\'s own address alone (brand.contact.email), a push to the admin who saved it' },
  sender: { type: 'string', default: 'marketing', description: 'Sender preset name' },
  providers: { type: 'array', default: [], description: 'Email roles to send through (["campaigns"], ["newsletter"]); omit for campaigns alone' },
  group: { type: 'string', default: '', description: 'Unsubscribe group key; omit for the sender preset\'s' },
  categories: { type: 'array', default: [], description: 'Provider categories the send is tagged with' },
});
