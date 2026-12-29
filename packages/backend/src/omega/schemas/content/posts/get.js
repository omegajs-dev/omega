/**
 * Schema for GET /content/posts
 * Each description is also the get_post MCP tool's (routeInputSchema()).
 */
export default() => ({
  url: { type: 'string', required: true, description: 'Full public URL of the post (e.g. https://site.com/blog/my-post)' },
  // Which web target to read the post from: optional for a brand with
  // one web target, required when it runs several
  target: { type: 'string', description: 'Web target name: required only when the brand runs several web targets' },
});
