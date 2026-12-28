/**
 * GET /admin/post - List a website's blog posts, or read one by its path
 * Admin/blogger endpoint to find a post in the brand's repo, on its default branch
 */
import { cmsWriteContext } from '../../../helpers/web-target.js';
import { postsFolder, postNameOf, isPostOf, wholeFolder, fileTexts, readPostFile } from '../../../helpers/post-files.js';

// What a post's front matter says about it, each null when it says nothing
const POST_FIELDS = ['title', 'description', 'author', 'id', 'tags', 'categories', 'source'];

// Newest first by the date in the name, one with no date last, then by the path. The names alone
// say it, so a page goes on after a post that is gone
function newestFirst(a, b) {
  const [dateA, dateB] = [a, b].map((path) => postNameOf(path).date || '');

  if (dateA !== dateB) {
    return dateA < dateB ? 1 : -1;
  }

  return a < b ? -1 : Number(a > b);
}

// A post's file read into its parts. One whose front matter is broken has its whole text as the
// body, so a person finds it and can mend it
function readPost(text) {
  try {
    return readPostFile(text);
  } catch (e) {
    return { frontmatter: null, body: text, parsed: null };
  }
}

// A post as the list answers it
function summarize({ path, target, parsed }) {
  const { date, slug } = postNameOf(path);
  const fields = POST_FIELDS.map((field) => [field, parsed?.post?.[field] ?? null]);

  return { path, target: target.name, slug, date, ...Object.fromEntries(fields) };
}

// One post with its text, null when the website has none at that path
async function readOne({ repository, target, posts, path }) {
  const file = posts.find((post) => post.path === path);

  if (!file) {
    return null;
  }

  const texts = await fileTexts({ ...repository, shas: [file.sha] });
  const { frontmatter, body, parsed } = readPost(texts.get(file.sha));

  return { ...summarize({ path, target, parsed }), sha: file.sha, frontmatter, body };
}

// One page of the posts after the cursor. Only the texts of that page are read
async function readPage({ repository, target, posts, limit, startAfter }) {
  const page = posts
    .filter((post) => !startAfter || newestFirst(post.path, startAfter) > 0)
    .sort((a, b) => newestFirst(a.path, b.path))
    .slice(0, limit);
  const texts = await fileTexts({ ...repository, shas: page.map((post) => post.sha), topOnly: true });

  return {
    posts: page.map(({ path, sha }) => summarize({ path, target, parsed: readPost(texts.get(sha)).parsed })),
    count: page.length,
    nextCursor: page.length === limit ? page.at(-1).path : null,
  };
}

export default async ({ ctx, omega, user, data }) => {
  // The brand's own repo, and WHICH website inside it: only that website's folder is listed
  const { octokit, source, target } = cmsWriteContext(omega.config, { user, data });
  const folder = postsFolder(target);
  const { path, limit, startAfter } = data;

  // A post that is gone is a good cursor, a path that never named a post is none
  if (startAfter && !isPostOf(target, startAfter)) {
    return ctx.respond(`startAfter names no record: ${startAfter}`, { code: 400 });
  }

  const read = async () => {
    const repository = { octokit, owner: source.owner, repo: source.name };
    const posts = (await wholeFolder({ ...repository, folder })).filter((file) => postNameOf(file.path));

    ctx.log(`Listed ${posts.length} posts in ${folder}`);

    return path
      ? readOne({ repository, target, posts, path })
      : readPage({ repository, target, posts, limit, startAfter });
  };

  // GitHub's own status is never the answer's: a 404 there would read as a post that is not there
  const answer = await read().catch(e => e);
  if (answer instanceof Error) {
    return ctx.respond(answer.message, { code: 500 });
  }

  if (!path) {
    return ctx.respond({ success: true, ...answer });
  }

  // The post is never printed: it is a whole file
  return answer
    ? ctx.respond({ success: true, post: answer }, { log: false })
    : ctx.respond('Post not found', { code: 404 });
};
