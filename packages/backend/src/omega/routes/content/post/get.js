/**
 * GET /content/post - Fetch blog post from GitHub
 * Public endpoint to retrieve blog post content
 */
import path from 'node:path/posix';
import { cmsContext } from '../../../helpers/web-target.js';
import { postsFolder, postNameOf, folderFiles, readPostFile } from '../../../helpers/post-files.js';
import { postPicture } from '@omega.js/devkit/post-picture';

// The full address of a post's main picture, null for a post with `image: false`. Only a
// post that names none costs the request for the files in its folder
async function headerImage({ image, id }, { slug, origin, target, octokit, source }) {
  const post = { image, id, slug };
  const guess = postPicture(post, () => false);
  if (image || image === false) return guess ? new URL(guess, origin).href : null;

  // A folder GitHub does not list answers no files, so the post still answers with the guess
  const { files } = await folderFiles({
    octokit,
    owner: source.owner,
    repo: source.name,
    folder: `${target.path}/src${path.dirname(guess)}`,
  }).catch(() => ({ files: [] }));
  const picture = postPicture(post, (address) => files.some((file) => file.path === `${target.path}/src${address}`));

  return `${origin}${picture.split('/').map(encodeURIComponent).join('/')}`;
}

export default async ({ ctx, omega, data, analytics }) => {
  // The brand's own repo, and WHICH website inside it: only that target's folder is
  // listed, so two websites sharing one backend never answer for each other
  const { octokit, source, target } = cmsContext(omega.config, data);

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

  // Every file under the target's posts folder, on the branch the edit writes first
  const list = await folderFiles({
    octokit,
    owner: source.owner,
    repo: source.name,
    folder: postsPath,
  }).catch(e => e);

  // Check for errors. A site with no post has no posts folder, so its list is empty
  if (list instanceof Error) {
    return ctx.respond(`Error listing posts: ${list}`, { code: 500 });
  }

  const { files, truncated } = list;

  ctx.log(`Listed ${files.length} files in ${postsPath}`, { slug, truncated });

  const file = files.find((item) => postNameOf(item.path)?.slug === slug);
  if (!file) {
    return truncated
      ? ctx.respond(`Error listing posts: GitHub cut the list of ${postsPath} short, and the post is not in the part it sent`, { code: 500 })
      : notFound();
  }

  // Fetch the content of the post
  const post = await octokit.rest.repos.getContent({
    owner: source.owner,
    repo: source.name,
    path: file.path,
  }).catch(e => e);

  ctx.log('Read', file.path);

  // Check for errors
  if (post instanceof Error) {
    return ctx.respond(`Error fetching post: ${post}`, { code: 500 });
  }

  // Decode the content
  const { frontmatter, body, parsed } = readPostFile(Buffer.from(post.data.content, 'base64').toString());
  const headerImageURL = await headerImage(parsed.post, { slug, origin: url.origin, target, octokit, source });

  // Track analytics
  analytics.event('content/post', { action: 'get' });

  // Never printed: it is a whole file
  return ctx.respond({
    // Meta
    target: target.name,
    name: post.data.name,
    path: post.data.path,
    size: post.data.size,
    sha: post.data.sha,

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
