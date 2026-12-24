/**
 * Ghostii article engine: the ONE home of the Ghostii request shape and the
 * admin/post payload, shared by the daily blog-auto-publisher cron and the
 * newsletter's linked article. Both call writeArticle(), then publishArticle().
 *
 * Ghostii (api.ghostii.ai) answers a generic article, NOT shaped to the post
 * format; `blocksToPost()` is the transform (docs/backend/ghostii.md).
 */
const fetch = require('wonderful-fetch');
const powertools = require('node-powertools');
const { withoutNulls } = require('@omega.js/config/merge');
const env = require('../env.js');

/**
 * Generate an article via the Ghostii API.
 *
 * @param {object} args
 * @param {object} args.brand - Public brand config ({ brand: { url, ... }, repo: { ... } })
 * @param {string} args.description - The article brief / prompt content
 * @param {string[]} [args.links] - Optional links to inject into the article body
 * @param {string} [args.sourceContent] - Reference article text for source-based generation
 * @param {object} [args.overrides] - Per-entry overrides for Ghostii API params
 * @returns {Promise<object>} { title, description, body, json, headerImageUrl, images, categories,
 *   keywords, links, outline }; `json` is the block array blocksToPost() consumes
 */
async function writeArticle({ brand, description, links, sourceContent, overrides }) {
  const o = overrides || {};

  const body = {
    // Ghostii's LIVE wire contract: its production backend runs an older
    // backend whose auth reads exactly this payload field. Renames to the
    // omega-admin-key header only when Ghostii itself migrates to the new
    // stack — never "fix" unilaterally (it would break article generation).
    backendManagerKey: env.get('OMEGA_ADMIN_KEY'),
    keywords: o.keywords || [],
    description: description,
    insertLinks: o.insertLinks ?? true,
    research: o.research ?? true,
    insertImages: o.insertImages ?? true,
    length: o.length || 'long',
    maxLinks: o.maxLinks || 6,
    headerImageUrl: o.headerImageUrl || 'unsplash',
    url: brand.brand.url,
    sectionQuantity: o.sectionQuantity || powertools.random(3, 6, { mode: 'gaussian' }),
    feedUrl: o.feedUrl || `${brand.brand.url}/feeds/posts.json`,
    links: links || [],
  };

  if (sourceContent) {
    body.sourceContent = sourceContent;
  }

  const start = Date.now();

  // Original URL: https://api.ghostii.ai/write/article
  // Firebase Hosting rewrites have a hard 60s proxy timeout that causes 502s
  // on slow AI pipelines. The raw Cloud Functions URL uses the function's own
  // 5-minute timeout instead.
  const result = await fetch('https://us-central1-ghostii.cloudfunctions.net/writeGlobal/write/article', {
    method: 'post',
    timeout: 180000,
    tries: 1,
    response: 'json',
    body: body,
  });

  const duration = Date.now() - start;
  console.log(`[@omega.js/backend:ghostii] writeArticle() completed in ${duration}ms (${(duration / 1000).toFixed(1)}s)`);

  return result;
}

/**
 * Transform Ghostii's generic JSON block array into @omega.js/backend's post shape.
 *
 * admin/post adds the title and header image itself from SEPARATE fields, so the
 * first heading-1 and the first image leave the body, which is every block left.
 *
 * @param {Array} json - Ghostii's block array: [{ name, content }], name one of
 *   heading-1..6, image, paragraph, blockquote, list.
 * @returns {{ title: string, headerImageUrl: string, body: string }}
 */
function blocksToPost(json) {
  const blocks = Array.isArray(json) ? json : [];

  const titleBlock = blocks.find((b) => b.name === 'heading-1');
  const imageBlock = blocks.find((b) => b.name === 'image');

  // Title: strip the leading markdown heading marker.
  const title = (titleBlock?.content || '').replace(/^#+\s*/, '').trim();

  // Header image: pull the URL out of `![alt](url)`.
  const imageMatch = (imageBlock?.content || '').match(/\((.*?)\)\s*$/);
  const headerImageUrl = imageMatch ? imageMatch[1] : '';

  // Body: everything except the title block and the header-image block.
  const body = blocks
    .filter((b) => b !== titleBlock && b !== imageBlock)
    .map((b) => b.content)
    .join('\n\n')
    .trim();

  return { title, headerImageUrl, body };
}

/**
 * Publish a Ghostii article to the brand's website repo via the admin/post route,
 * which derives the target repo from ITS OWN brand config, so none is sent.
 * @param {object} ctx - @omega.js/backend ctx instance
 * @param {object} args
 * @param {object} args.brand - Public brand config ({ brand: { url, ... } })
 * @param {object} args.article - The article from writeArticle()
 * @param {number} args.id - Post ID (unix timestamp)
 * @param {string} [args.author] - Author slug (admin/post picks a default if unset)
 * @param {string} [args.postPath='ghostii'] - Sub-folder under _posts/{year}/
 * @returns {Promise<object>} { post, url, slug, path }: `url` is the public blog URL, `path` null when nothing was published
 */
async function publishArticle(ctx, { brand, article, id, author, postPath, source }) {
  // Stricter than isCapturing(): extended mode still writes the article for real, but no
  // testing run may commit to a website's repo, where the next deploy would ship it
  if (ctx.isTesting()) {
    ctx.log('publishArticle(): Article not published (testing mode, extended included)');

    return { post: null, url: null, slug: '', path: null };
  }

  const apiUrl = ctx.omega.getApiUrl();

  // Transform Ghostii's generic JSON into @omega.js/backend's post shape (title + header image
  // as separate fields, body = content only). Fall back to the legacy flat fields
  // for older Ghostii responses that don't include `json`.
  const post = blocksToPost(article.json);
  const title = post.title || article.title;
  const headerImageUrl = post.headerImageUrl || article.headerImageUrl;
  const body = article.json ? post.body : article.body;

  // The route refuses a sent null, and Ghostii may answer one: an absent value is left out
  const postBody = withoutNulls({
    title: title,
    url: title,
    description: article.description,
    headerImageURL: headerImageUrl,
    body: body,
    id: id,
    author: author,
    categories: article.categories,
    tags: article.keywords,
    postPath: postPath || 'ghostii',
    source: source,
  });

  console.log(`[@omega.js/backend:ghostii] publishArticle() source=${postBody.source}`);

  const result = await fetch(`${apiUrl}/omega/admin/post`, {
    method: 'POST',
    timeout: 90000,
    tries: 1,
    response: 'json',
    headers: {
      'omega-admin-key': env.get('OMEGA_ADMIN_KEY'),
    },
    body: postBody,
  });

  // admin/post returns the resolved `settings` (incl. the slugified `url` and repo `path`).
  // The post template sets no permalink, so the public URL follows the
  // blog convention: {brand.url}/blog/{slug}.
  const slug = result?.url || '';
  const publicUrl = `${(brand.brand.url || '').replace(/\/$/, '')}/blog/${slug}`;

  return {
    post: result,
    url: slug ? publicUrl : null,
    slug,
    path: result?.path || null,
  };
}

module.exports = { writeArticle, publishArticle, blocksToPost };
