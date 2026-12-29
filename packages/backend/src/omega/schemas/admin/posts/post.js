/**
 * Schema for POST /admin/posts (create)
 * Each description is also the create_post MCP tool's (routeInputSchema()).
 */
export default() => ({
  title: { type: 'string', required: true, description: 'Post title' },
  url: { type: 'string', required: true, description: 'Post slug: a "blog/" prefix is dropped and the rest slugified' },
  description: { type: 'string', required: true, description: 'Post description, written to its frontmatter' },
  headerImageURL: { type: 'string', required: true, description: 'Header image URL, downloaded into the post\'s images' },
  body: { type: 'string', required: true, description: 'Post body (markdown); its images are downloaded and relinked to the post\'s own copies' },
  author: { type: 'string', description: 'Author id; a random house author when omitted' },
  tags: { type: 'array', of: { type: 'string' }, default: [], description: 'Post tags' },
  categories: { type: 'array', of: { type: 'string' }, default: [], description: 'Post categories' },
  layout: { type: 'string', default: 'blueprint/blog/post', description: 'Layout the post renders with' },
  date: { type: 'string', description: 'Publish date; the post file is dated the day before it, yesterday when omitted' },
  id: { type: 'number', description: 'Post id, naming its image folder (post-<id>); the current unix second when omitted. Send the same id when you send the same post again: a post that is there already is then answered as made, and never made twice. The answer says existed then, and holds the words that are stored, which may be others than were sent' },
  postPath: { type: 'string', default: 'guest', description: 'Folder under the year\'s _posts the post is written to' },
  // Which web target the post belongs to: optional for a brand with one
  // web target, required when it runs several
  target: { type: 'string', description: 'Web target name: required only when the brand runs several web targets' },
  source: { type: 'string', description: 'Where the post came from, written to its frontmatter' },
  // Content-publish implies deploy: false opts out of the build dispatch
  deploy: { type: 'boolean', default: true, description: 'Dispatch the site build after the commit; false skips it' },
});
