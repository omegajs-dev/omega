/**
 * The built-in MCP tools for Firestore: read, write and query documents through the admin routes.
 */
module.exports = [
  {
    name: 'firestore_read',
    description: 'Read a Firestore document by path (e.g. "users/abc123")',
    role: 'admin',
    method: 'GET',
    path: '/omega/admin/firestore',
    annotations: { title: 'Read a Firestore document', readOnlyHint: true },
  },
  {
    name: 'firestore_write',
    description: 'Write/merge a Firestore document. Set merge=false to overwrite entirely.',
    role: 'admin',
    method: 'POST',
    path: '/omega/admin/firestore',
    annotations: { title: 'Write a Firestore document', readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  },
  {
    name: 'firestore_query',
    description: 'Query a Firestore collection with where clauses, ordering, and limits.',
    role: 'admin',
    method: 'POST',
    path: '/omega/admin/firestore/query',
    annotations: { title: 'Query a Firestore collection', readOnlyHint: true },
  },
];
