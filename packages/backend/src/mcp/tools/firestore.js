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
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Firestore document path (e.g. "users/abc123")' },
      },
      required: ['path'],
    },
  },
  {
    name: 'firestore_write',
    description: 'Write/merge a Firestore document. Set merge=false to overwrite entirely.',
    role: 'admin',
    method: 'POST',
    path: '/omega/admin/firestore',
    annotations: { title: 'Write a Firestore document', readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Firestore document path (e.g. "users/abc123")' },
        document: { type: 'object', description: 'Document data to write' },
        merge: { type: 'boolean', description: 'Merge with existing document (default: true)', default: true },
      },
      required: ['path', 'document'],
    },
  },
  {
    name: 'firestore_query',
    description: 'Query a Firestore collection with where clauses, ordering, and limits. Each query in the array has: collection (string), where (array of {field, operator, value}), orderBy (array of {field, order}), limit (number).',
    role: 'admin',
    method: 'POST',
    path: '/omega/admin/firestore/query',
    annotations: { title: 'Query a Firestore collection', readOnlyHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        queries: {
          type: 'array',
          description: 'Array of query objects',
          items: {
            type: 'object',
            properties: {
              collection: { type: 'string', description: 'Collection path (e.g. "users")' },
              where: {
                type: 'array',
                description: 'Where clauses',
                items: {
                  type: 'object',
                  properties: {
                    field: { type: 'string' },
                    operator: { type: 'string', description: 'Firestore operator: ==, !=, <, <=, >, >=, in, not-in, array-contains, array-contains-any' },
                    value: { description: 'Value to compare against' },
                  },
                  required: ['field', 'operator', 'value'],
                },
              },
              orderBy: {
                type: 'array',
                description: 'Order by clauses',
                items: {
                  type: 'object',
                  properties: {
                    field: { type: 'string' },
                    order: { type: 'string', enum: ['asc', 'desc'], default: 'asc' },
                  },
                  required: ['field'],
                },
              },
              limit: { type: 'number', description: 'Max documents to return' },
            },
            required: ['collection'],
          },
        },
      },
      required: ['queries'],
    },
  },
];
