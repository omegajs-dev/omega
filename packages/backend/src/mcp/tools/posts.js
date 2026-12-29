/**
 * The built-in MCP tools for blog posts: list, create, update and delete them, and fetch one by its public URL.
 */
module.exports = [
  {
    name: 'list_posts',
    description: 'List the website\'s blog posts, newest first, one page at a time: each with its file\'s path, date, slug and front matter (title, description, author, tags, categories). With path it reads that one post, with its text. A post whose front matter is broken is listed too, its title null.',
    role: 'admin',
    method: 'GET',
    path: '/omega/admin/posts',
    annotations: { title: 'List blog posts', readOnlyHint: true, openWorldHint: true },
  },
  {
    name: 'create_post',
    description: 'Create a blog post. It fetches the pictures, stores them beside the post and points the text at them. On a live backend it goes into the website\'s GitHub repo; on a local one it stays on that computer, and the answer says local.',
    role: 'admin',
    method: 'POST',
    path: '/omega/admin/posts',
    annotations: { title: 'Create a blog post', readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  },
  {
    name: 'update_post',
    description: 'Update an existing blog post. It finds the post by its URL and saves the changes where create_post puts a new one.',
    role: 'admin',
    method: 'PUT',
    path: '/omega/admin/posts',
    annotations: { title: 'Update a blog post', readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  },
  {
    name: 'delete_post',
    description: 'Delete a blog post and its pictures, and build the site without it. A local backend deletes only a post that was made there. Takes the path of the post\'s file: list_posts and get_post answer it in path.',
    role: 'admin',
    method: 'DELETE',
    path: '/omega/admin/posts',
    annotations: { title: 'Delete a blog post', readOnlyHint: false, destructiveHint: true, openWorldHint: true },
  },
  {
    name: 'get_post',
    description: 'Fetch a blog post by its public URL: returns the markdown body, raw frontmatter, parsed metadata (title, description, author, tags, categories), and its file\'s path and sha. Use before update_post to edit an existing post.',
    role: 'public',
    method: 'GET',
    path: '/omega/content/posts',
    annotations: { title: 'Get a blog post', readOnlyHint: true, openWorldHint: true },
  },
];
