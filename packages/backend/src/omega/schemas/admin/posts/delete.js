/**
 * Schema for DELETE /admin/posts (delete)
 * Each description is also the delete_post MCP tool's (routeInputSchema()).
 */
export default() => ({
  path: { type: 'string', required: true, description: 'The post\'s file in the repo, exactly as list_posts, get_post or create_post answers it in path (e.g. targets/web/src/_posts/2026/guest/2026-01-14-my-post.md)' },
  // Which web target the post belongs to: optional for a brand with one
  // web target, required when it runs several
  target: { type: 'string', description: 'Web target name: required only when the brand runs several web targets' },
  // Content-publish implies deploy: false opts out of the build dispatch
  deploy: { type: 'boolean', default: true, description: 'Dispatch the site build after the commit; false skips it' },
});
