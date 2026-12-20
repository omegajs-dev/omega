/**
 * Surface: schema, GET /notes (an optional input with a default)
 * Each description is also the list_notes MCP tool's
 * Doc: node_modules/@omega.js/manager/docs/backend/schemas.md
 */
export default () => ({
  limit: { type: 'number', default: 20, min: 1, max: 100, description: 'How many notes to return, 100 at most' },
});
