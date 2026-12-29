/**
 * Schema for POST /marketing/contacts
 * Each description is also the create_contact MCP tool's (routeInputSchema()).
 */
export default() => ({
  email: { type: 'string', required: true, description: 'Contact email address' },
  firstName: { type: 'string', default: '', description: 'First name' },
  lastName: { type: 'string', default: '', description: 'Last name' },
  source: { type: 'string', default: 'unknown', description: 'Contact source (e.g. "manual", "import")' },
  tags: { type: 'array', of: { type: 'string' }, default: [], description: 'Contact tags (admin only)' },
  skipValidation: { type: 'boolean', default: false, description: 'Skip email validation but the format check (admin only)' },
  'g-recaptcha-response': { type: 'string', description: 'The reCAPTCHA token a public sign-up sends; an admin caller skips the check' },
});
