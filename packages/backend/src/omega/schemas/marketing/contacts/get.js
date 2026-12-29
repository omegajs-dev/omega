/**
 * Schema for GET /marketing/contacts
 * Its description is also the get_contact MCP tool's (routeInputSchema()).
 */
export default() => ({
  email: { type: 'string', required: true, description: 'Contact email to look up' },
});
