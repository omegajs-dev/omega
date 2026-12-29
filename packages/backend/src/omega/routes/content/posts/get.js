/**
 * GET /content/posts - Read a blog post by its address
 * Public endpoint to retrieve blog post content from a website's files
 */
import path from 'node:path/posix';
import { cmsContext } from '../../../helpers/web-target.js';
import { failureCode } from '../../../helpers/site-files/index.js';
import { postsFolder, postNameOf, readPostFile } from '../../../helpers/post-files.js';
import { postPicture } from '@omega.js/devkit/post-picture';

// The full address of a post's main picture, null for a post with `image: false`. Only a
// post that names none costs the request for the files in its folder
async function headerImage({ image, id }, { slug, origin, target, files }) {
  const post = { image, id, slug };
  const guess = postPicture(post, () => false);
  if (image || image === false) return guess ? new URL(guess, origin).href : null;

  // A folder that cannot be listed answers no files, so the post still answers with the guess
  const pictures = await files.list(`${target.path}/src${path.dirname(guess)}`).catch(() => ({ files: [] }));
  const picture = postPicture(post, (address) => pictures.files.some((file) => file.path === `${target.path}/src${address}`));

  return `${origin}${picture.split('/').map(encodeURIComponent).join('/')}`;
}

export default async ({ ctx, data, analytics }) => {
  // WHICH website of the brand, and its files: only that target's folder is listed, so
  // two websites sharing one backend never answer for each other
  const { files, target } = cmsContext(ctx, data);

  // Check for required parameters
  if (!data.url) {
    return ctx.respond('Missing required parameter: url', { code: 400 });
  }

  let url;
  try {
    url = new URL(data.url);
  } catch (e) {
    return ctx.respond('Invalid URL', { code: 400 });
  }

  // Every miss answers the same, whatever it missed on
  const postsPath = postsFolder(target);
  const notFound = () => ctx.respond(`Post not found in ${postsPath}`, { code: 404 });

  // The last part of the address, as a person reads it, is the post's name
  let slug;
  try {
    slug = decodeURIComponent(url.pathname.split('/').filter(Boolean).pop() || '');
  } catch (e) {
    // A broken escape (`%E0%A4%A`) names no file
    return notFound();
  }

  // Every file under the target's posts folder, where the edit writes first
  const list = await files.list(postsPath).catch(e => e);

  // Check for errors. A site with no post has no posts folder, so its list is empty
  if (list instanceof Error) {
    return ctx.respond(`Error listing posts: ${list}`, { code: failureCode(list) });
  }

  const { truncated } = list;

  ctx.log(`Listed ${list.files.length} files in ${postsPath}`, { slug, truncated });

  const file = list.files.find((item) => postNameOf(item.path)?.slug === slug);
  if (!file) {
    return truncated
      ? ctx.respond(`Error listing posts: GitHub cut the list of ${postsPath} short, and the post is not in the part it sent`, { code: 500 })
      : notFound();
  }

  // Fetch the content of the post
  const post = await files.read(file.path).catch(e => e);

  ctx.log('Read', file.path);

  // Check for errors: one that is gone since the list, and one too big to read, have no text
  if (post instanceof Error || !post?.bytes) {
    return ctx.respond(`Error fetching post: ${post instanceof Error ? post : 'its text could not be read'}`, { code: 500 });
  }

  // Read its parts
  const { frontmatter, body, parsed } = readPostFile(post.bytes.toString());
  const headerImageURL = await headerImage(parsed.post, { slug, origin: url.origin, target, files });

  // Track analytics
  analytics.event('content/posts', { action: 'get' });

  // Never printed: it is a whole file
  return ctx.respond({
    // Meta
    target: target.name,
    name: path.basename(file.path),
    path: file.path,
    size: post.size,
    sha: post.sha,

    // Content
    frontmatter: frontmatter,
    body: body,

    // Parsed
    title: parsed.post.title,
    description: parsed.post.description,
    author: parsed.post.author,
    id: parsed.post.id,
    tags: parsed.post.tags,
    categories: parsed.post.categories,
    source: parsed.post.source || null,

    // Derived
    headerImageURL: headerImageURL,
  }, { log: false });
};
