/**
 * Schema for DELETE /marketing/contact
 * Its description is also the delete_contact MCP tool's (routeInputSchema()).
 */
export default() => ({
  email: { type: 'string', required: true, description: 'Contact email to remove' },
});
