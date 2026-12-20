/**
 * Schema for GET /marketing/campaign
 * Each description is also the list_campaigns MCP tool's (routeInputSchema()).
 */
export default() => ({
  id: { type: 'string', default: '', description: 'Get a specific campaign by ID' },
  start: { type: ['string', 'number'], default: '', description: 'Start date filter (ISO string or unix timestamp)' },
  end: { type: ['string', 'number'], default: '', description: 'End date filter (ISO string or unix timestamp)' },
  status: { type: 'string', default: '', description: 'Filter by status: pending, processing, sent, failed' },
  type: { type: 'string', default: '', description: 'Filter by type: email, push' },
  limit: { type: ['string', 'number'], default: 100, description: 'Max results' },
});
