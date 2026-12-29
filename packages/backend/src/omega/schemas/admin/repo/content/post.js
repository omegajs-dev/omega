/**
 * Schema for POST /admin/repo/content
 */
export default() => ({
  path: { type: 'string', required: true },
  content: { type: 'string', required: true, trim: false },
  type: { type: 'string', default: 'text' },
  // Which web target the file belongs to: optional for a brand with one
  // web target, required when it runs several
  target: { type: 'string' },
});
