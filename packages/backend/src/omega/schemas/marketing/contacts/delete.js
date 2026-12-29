/**
 * Schema for DELETE /marketing/contacts
 * Its description is also the delete_contact MCP tool's (routeInputSchema()).
 */
export default() => ({
  email: { type: 'string', required: true, description: 'Contact email to remove' },
});
