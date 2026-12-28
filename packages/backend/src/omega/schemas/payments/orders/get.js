/**
 * Schema for GET /payments/orders
 * Each description is also the list_orders MCP tool's (routeInputSchema()).
 */
// The one Omega instance: a schema loads per request, long after boot
import omega from '../../../index.js';

export default() => ({
  id: { type: 'string', default: '', description: 'Get a specific order by ID' },
  ...omega.utilities.listFields({ limit: 20 }),
});
