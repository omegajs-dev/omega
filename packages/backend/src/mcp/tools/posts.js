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
  },
  {
    name: 'update_post',
    description: 'Update an existing blog post. Fetches the post by URL and uploads changes via GitHub.',
    role: 'admin',
    method: 'PUT',
    path: '/omega/admin/post',
    annotations: { title: 'Update a blog post', readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  },
  {
    name: 'get_post',
    description: 'Fetch a blog post by its public URL: returns the markdown body, raw frontmatter, parsed metadata (title, description, author, tags, categories), and the GitHub path/sha. Use before update_post to edit an existing post.',
    role: 'public',
    method: 'GET',
    path: '/omega/content/post',
    annotations: { title: 'Get a blog post', readOnlyHint: true, openWorldHint: true },
  },
];
