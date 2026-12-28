/**
 * Schema for DELETE /admin/repo/content
 */
export default() => ({
  path: { type: 'string', required: true },
  // Which web target the file belongs to: optional for a brand with one
  // web target, required when it runs several
  target: { type: 'string' },
});
