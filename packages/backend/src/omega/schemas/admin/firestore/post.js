/**
 * Schema for POST /admin/firestore
 * Each description is also the firestore_write MCP tool's (routeInputSchema()).
 */
export default() => ({
  path: { type: 'string', required: true, description: 'Firestore document path (e.g. "users/abc123")' },
  document: { type: 'object', default: {}, trim: false, description: 'Document data to write' },
  merge: { type: 'boolean', default: true, description: 'Merge with the existing document; false overwrites it entirely' },
  metadataTag: { type: 'string', default: 'admin/firestore', description: 'The tag stamped on the written document\'s metadata' },
});
