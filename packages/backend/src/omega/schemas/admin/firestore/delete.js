/**
 * Schema for DELETE /admin/firestore
 * Its description is also the firestore_delete MCP tool's (routeInputSchema()).
 */
export default() => ({
  path: { type: 'string', required: true, description: 'Firestore document path (e.g. "feedback/abc123")' },
});
