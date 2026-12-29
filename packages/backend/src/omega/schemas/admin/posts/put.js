/**
 * Schema for PUT /admin/posts (edit)
 * Each description is also the update_post MCP tool's (routeInputSchema()).
 */
export default() => ({
  url: { type: 'string', required: true, description: 'Blog post URL to update' },
  body: { type: 'string', required: true, description: 'Updated post content body' },
  title: { type: 'string', description: 'The post\'s title: a "# <title>" heading line equal to it, case ignored, is stripped from the body; with no title nothing is stripped. The stored title never changes' },
  // Which web target the post belongs to: optional for a brand with one
  // web target, required when it runs several
  target: { type: 'string', description: 'Web target name: required only when the brand runs several web targets' },
  // Content-publish implies deploy: false opts out of the build dispatch
  deploy: { type: 'boolean', default: true, description: 'Dispatch the site build after the commit; false skips it' },
});
