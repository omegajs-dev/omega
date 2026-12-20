/**
 * Schema for GET /admin/users/list
 * Each description is also the list_users MCP tool's (routeInputSchema()).
 */
export default() => ({
  limit: { type: 'number', default: 20, min: 1, max: 100, description: 'Page size, clamped to 1 through 100' },
  search: { type: 'string', default: '', description: 'Email or UID prefix filter' },
  startAfter: { type: 'string', default: '', description: 'UID cursor from the previous page\'s nextCursor' },
});
