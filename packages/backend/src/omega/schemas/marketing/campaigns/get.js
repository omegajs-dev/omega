/**
 * Schema for GET /marketing/campaigns
 * Each description is also the list_campaigns MCP tool's (routeInputSchema()).
 */
// The one Omega instance: a schema loads per request, long after boot
import omega from '../../../index.js';

export default() => ({
  id: { type: 'string', default: '', description: 'Get a specific campaign by ID' },
  start: { type: ['string', 'number'], default: '', description: 'Start date filter (ISO string or unix timestamp); a date alone is its first second, UTC' },
  end: { type: ['string', 'number'], default: '', description: 'End date filter (ISO string or unix timestamp); a date alone is its first second, UTC' },
  status: { type: 'string', default: '', description: 'Filter by status: pending, processing, sent, failed' },
  type: { type: 'string', default: '', description: 'Filter by type: email, push' },
  ...omega.utilities.listFields({ limit: 100 }),
});
