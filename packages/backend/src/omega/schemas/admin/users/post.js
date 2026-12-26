/**
 * Schema for POST /admin/users
 */
export default() => ({
  // No default: the code that makes an account says who it is for
  kind: { type: 'string', required: true, enum: ['person', 'service'] },
  email: { type: 'string', required: true },
  password: { type: 'string' },
  displayName: { type: 'string' },
  emailVerified: { type: 'boolean', default: false },
});
