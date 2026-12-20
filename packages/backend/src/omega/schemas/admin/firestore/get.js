/**
 * Schema for GET /admin/firestore
 * Its description is also the firestore_read MCP tool's (routeInputSchema()).
 */
export default() => ({
  path: { type: 'string', required: true, description: 'Firestore document path (e.g. "users/abc123")' },
});
