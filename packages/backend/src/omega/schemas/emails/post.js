/**
 * Schema for POST /emails
 */
export default() => ({
  id: { type: 'string', required: true },
  email: { type: 'string', required: true },
  name: { type: 'string', default: '' },
});
