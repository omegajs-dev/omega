/**
 * Schema for GET /admin/users
 * Each description is also the list_users MCP tool's (routeInputSchema()).
 */
// The one Omega instance: a schema loads per request, long after boot
import omega from '../../../index.js';

export default() => ({
  uid: { type: 'string', default: '', description: 'One account by its UID: answers that account alone, with its whole record but no secret' },
  email: { type: 'string', default: '', description: 'One account by its email address, as uid does' },
  search: { type: 'string', default: '', description: 'The start of an email address, or one whole UID' },
  ...omega.utilities.listFields({ limit: 20 }),
});
