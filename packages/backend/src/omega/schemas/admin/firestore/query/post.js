/**
 * Schema for POST /admin/firestore/query
 * Its description is also the firestore_query MCP tool's (routeInputSchema()).
 */
export default() => ({
  queries: {
    type: 'array',
    of: { type: 'object' },
    default: [],
    description: 'Queries to run, their documents returned together, each path once. Each query: { collection (e.g. "users"), where: [{ field, operator (==, !=, <, <=, >, >=, in, not-in, array-contains, array-contains-any), value }], orderBy: [{ field, order: asc | desc }], limit, startAt, startAfter, endAt, endBefore, filter: [{ field ("a || b" tries each), matches (a regular expression written /pattern/flags the string value must match) }] }; where, orderBy and filter also take a single item',
  },
});
