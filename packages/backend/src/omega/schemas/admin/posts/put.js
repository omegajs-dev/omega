/**
 * Schema for PUT /admin/posts (edit)
 * Each description is also the update_post MCP tool's (routeInputSchema()).
 */
// Only `url` is required: the route changes the fields that were sent, and keeps every other one
export default() => ({
  url: { type: 'string', required: true, description: 'Blog post URL to update' },
  body: { type: 'string', description: 'The new text (markdown), whole; its images on other sites are downloaded and relinked to the post\'s own copies. An empty one changes nothing' },
  title: { type: 'string', description: 'The new title, never empty. The address stays as it is. A "# <title>" heading line equal to it, case ignored, is stripped from a body sent with it' },
  description: { type: 'string', description: 'The new description, never empty' },
  headerImageURL: { type: 'string', description: 'URL of the new header image, downloaded into the post\'s images in the old one\'s place. An empty one changes nothing' },
  author: { type: 'string', description: 'The new author id; an empty one takes the author out, so the post shows the brand' },
  tags: { type: 'array', of: { type: 'string' }, description: 'All of the post\'s tags, in the old ones\' place' },
  categories: { type: 'array', of: { type: 'string' }, description: 'All of the post\'s categories, in the old ones\' place' },
  // Which web target the post belongs to: optional for a brand with one
  // web target, required when it runs several
  target: { type: 'string', description: 'Web target name: required only when the brand runs several web targets' },
  // Content-publish implies deploy: false opts out of the build dispatch
  deploy: { type: 'boolean', default: true, description: 'Dispatch the site build after the commit; false skips it' },
});
