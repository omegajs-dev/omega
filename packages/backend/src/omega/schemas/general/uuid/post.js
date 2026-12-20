/**
 * Schema for POST /general/uuid
 * Each description is also the generate_uuid MCP tool's (routeInputSchema()).
 */
import env from '../../../libraries/env.js';

export default() => ({
  name: { type: 'string', description: 'Name for v5 UUID generation' },
  input: { type: 'string', description: 'Input string for v5 UUID, read when name is omitted' },
  version: { type: ['string', 'number'], default: '5', description: 'UUID version: 4 (random) or 5 (namespace-based)' },
  namespace: { type: 'string', default: () => env.get('OMEGA_NAMESPACE'), description: 'UUID namespace; the brand\'s own when omitted' },
});
