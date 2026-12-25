/**
 * GET /content/post - Fetch blog post from GitHub
 * Public endpoint to retrieve blog post content
 */
import path from 'node:path/posix';
import { parse } from 'yaml';
import { cmsContext } from '../../../helpers/web-target.js';
import { postPicture } from '@omega.js/devkit/post-picture';

// A post's file and its name: the date is optional, as it is to the website's build
const POST_FILE = /(?:^|\/)(?:\d{4}-\d{2}-\d{2}-)?([^/]+)\.(?:md|html)$/;

// The files GitHub lists in one folder of the brand's repo. A folder it does not list
// answers none
async function filesIn(folder, { octokit, source }) {
  const list = await octokit.rest.git.getTree({
    owner: source.owner,
    repo: source.name,
    tree_sha: `HEAD:${folder}`,
  }).catch(e => e);

  return list instanceof Error ? [] : list.data.tree.map((item) => item.path);
}

// The full address of a post's main picture, null for a post with `image: false`. Only a
// post that names none costs the request for the files in its folder
async function headerImage({ image, id }, { slug, origin, target, octokit, source }) {
  const post = { image, id, slug };
  const guess = postPicture(post, () => false);
  if (image || image === false) return guess ? new URL(guess, origin).href : null;

  const files = await filesIn(`${target.path}/src${path.dirname(guess)}`, { octokit, source });
  const picture = postPicture(post, (address) => files.includes(path.basename(address)));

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
  const postsPath = `${target.path}/src/_posts`;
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
  const list = await octokit.rest.git.getTree({
    owner: source.owner,
    repo: source.name,
    tree_sha: `HEAD:${postsPath}`,
    recursive: '1',
  }).catch(e => e);

  // Check for errors. A site with no post has no posts folder, so that is a miss
  if (list instanceof Error) {
    return list.status === 404
      ? notFound()
      : ctx.respond(`Error listing posts: ${list}`, { code: 500 });
  }

  const { tree, truncated } = list.data;

  ctx.log(`Listed ${tree.length} entries in ${postsPath}`, { slug, truncated });

  const file = tree.find((item) => item.type === 'blob' && POST_FILE.exec(item.path)?.[1] === slug);
  if (!file) {
    return truncated
      ? ctx.respond(`Error listing posts: GitHub cut the list of ${postsPath} short, and the post is not in the part it sent`, { code: 500 })
      : notFound();
  }

  // Fetch the content of the post
  const post = await octokit.rest.repos.getContent({
    owner: source.owner,
    repo: source.name,
    path: `${postsPath}/${file.path}`,
  }).catch(e => e);

  ctx.log('Post', post);

  // Check for errors
  if (post instanceof Error) {
    return ctx.respond(`Error fetching post: ${post}`, { code: 500 });
  }

  // Decode the content
  const fullContent = Buffer.from(post.data.content, 'base64').toString();
  const splitContent = fullContent.split('---');
  const frontmatter = splitContent[1].trim();
  const body = splitContent.slice(2).join('---').trim();
  const parsed = parse(frontmatter);
  const headerImageURL = await headerImage(parsed.post, { slug, origin: url.origin, target, octokit, source });

  // Track analytics
  analytics.event('content/post', { action: 'get' });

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
  });
};
