/**
 * The built-in MCP tools for blog posts: create and update a post, and fetch one by its public URL.
 */
module.exports = [
  {
    name: 'create_post',
    description: 'Create a blog post. Handles image downloading, GitHub upload, and body rewriting.',
    role: 'admin',
    method: 'POST',
    path: '/omega/admin/post',
    annotations: { title: 'Create a blog post', readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Post title' },
        body: { type: 'string', description: 'Post body (markdown)' },
        tags: { type: 'array', items: { type: 'string' }, description: 'Post tags' },
        categories: { type: 'array', items: { type: 'string' }, description: 'Post categories' },
        headerImageURL: { type: 'string', description: 'Header image URL' },
        status: { type: 'string', description: 'Post status (e.g. "draft", "published")' },
        target: { type: 'string', description: 'Web target name: required only when the brand runs several web targets' },
      },
      required: ['title', 'body'],
    },
  },
  {
    name: 'update_post',
    description: 'Update an existing blog post. Fetches the post by URL and uploads changes via GitHub.',
    role: 'admin',
    method: 'PUT',
    path: '/omega/admin/post',
    annotations: { title: 'Update a blog post', readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Blog post URL to update' },
        body: { type: 'string', description: 'Updated post content body' },
        title: { type: 'string', description: 'Updated post title' },
        postPath: { type: 'string', description: 'Path to the post (default: "guest")' },
        target: { type: 'string', description: 'Web target name: required only when the brand runs several web targets' },
      },
      required: ['url', 'body'],
    },
  },
  {
    name: 'get_post',
    description: 'Fetch a blog post by its public URL: returns the markdown body, raw frontmatter, parsed metadata (title, description, author, tags, categories), and the GitHub path/sha. Use before update_post to edit an existing post.',
    role: 'public',
    method: 'GET',
    path: '/omega/content/post',
    annotations: { title: 'Get a blog post', readOnlyHint: true, openWorldHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Full public URL of the post (e.g. https://site.com/blog/my-post)' },
        target: { type: 'string', description: 'Web target name: required only when the brand runs several web targets' },
      },
      required: ['url'],
    },
  },
];
