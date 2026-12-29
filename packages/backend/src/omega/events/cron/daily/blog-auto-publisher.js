/**
 * Blog auto publisher, a daily cron job: writes and publishes posts through an
 * article engine (default: Ghostii), one pass per `config.blog.content[]` entry. The
 * source types and their fallback order: docs/backend/ghostii.md.
 *
 * Source picking, dedup and tracking live in the shared source-resolver library, the
 * SAME resolution the newsletter generator uses.
 */
import powertools from 'node-powertools';
import moment from 'moment';
import fetch from 'wonderful-fetch';
import { chosenProvider } from '@omega.js/config';
import { shuffle } from '@omega.js/client/modules/shuffle.js';

import {
  PROMPT_SOURCE,
  PROMPT,
  resolveSources,
  trackContentSource,
  getRecentTitles,
} from '../../../libraries/content/source-resolver.js';
import { isCapturing } from '../../../libraries/capture-gate.js';
import { buildPublicConfig } from '../../../routes/brand/public-config.js';
import { redactTextForLog } from '../../../helpers/log-redaction.js';

let postId;

export default async ({ ctx, omega, context }) => {
  // External boundary (live feed fetches + AI generation + publishing) — the
  // cron entry gates itself like every other external call. Ungated, a normal
  // test run harvests real feeds from the consumer's blog config, delaying the
  // serial omega_cronDaily sequence past the usage suite's reset-usage timeout.
  if (isCapturing(ctx)) {
    ctx.log('Blog auto-publisher skipped (test mode without TEST_EXTENDED_MODE)');
    return;
  }

  if (!omega.config.blog?.enabled) {
    ctx.log('Blog auto-publisher disabled in config');
    return;
  }

  const blog = omega.config.blog;
  const providerName = chosenProvider(blog.providers, 'ghostii');
  if (!providerName) {
    ctx.log('Blog auto-publisher skipped: no writer is named in blog.providers');
    return;
  }

  if (!blog.content) {
    ctx.log('Blog auto-publisher skipped: no blog.content in config');
    return;
  }

  ctx.log('Starting...');

  postId = moment().unix();

  const brandConfig = buildPublicConfig(omega.config);
  ctx.log('Brand config', brandConfig);

  const contentArray = powertools.arrayify(blog.content);
  const admin = omega.firebase.admin;

  // A path known only at the call: the article engine the config names
  const { default: provider } = await import(`../../../libraries/content/${providerName}.js`);

  // The source items this run used, so no two of its articles share one, published or not
  const sessionUsed = new Set();

  for (const entry of contentArray) {
    entry.quantity = entry.quantity || 0;
    entry.sources = entry.sources || [];
    entry.links = shuffle(entry.links || []);
    entry.instructions = entry.instructions || '';
    entry.tone = entry.tone || 'professional';
    entry.categories = entry.categories || [];
    entry.keywords = entry.keywords || [];
    entry.chance = entry.chance || 1.0;
    entry.author = entry.author || undefined;
    entry.postPath = entry.postPath || providerName;
    entry.overrides = entry.overrides || {};

    if (entry.brand && entry.brandUrl) {
      entry.brand = await fetchRemoteBrand(entry.brandUrl).catch((e) => e);
      if (entry.brand instanceof Error) {
        ctx.error('Error fetching remote brand data', entry.brand);
        continue;
      }
    } else {
      entry.brand = brandConfig;
    }

    ctx.log(`Entry (brand=${entry.brand.brand.id})`, entry);

    if (!entry.quantity || !entry.sources.length) {
      ctx.log('Quitting because quantity is 0 or no sources');
      continue;
    }

    const chance = Math.random();
    if (chance > entry.chance) {
      ctx.log(`Quitting because the chance is not met (${chance} <= ${entry.chance})`);
      continue;
    }

    const result = await harvest(ctx, entry, admin, provider, omega, sessionUsed).catch((e) => e);
    if (result instanceof Error) {
      throw result;
    }

    ctx.log('Finished!', result);
  }
};

async function fetchRemoteBrand(brandUrl) {
  return fetch(`${brandUrl}/omega/brand`, {
    timeout: 120000,
    tries: 3,
    response: 'json',
  });
}

async function harvest(ctx, entry, admin, provider, omega, sessionUsed) {
  ctx.log(`harvest(): Starting ${entry.brand.brand.id}...`);

  const recentTitles = admin
    ? await getRecentTitles(admin, entry.brand.brand.id).catch((e) => {
        ctx.error('harvest(): Error fetching recent titles (continuing)', e);
        return [];
      })
    : [];
  const runTitles = [];

  if (recentTitles.length) {
    ctx.log(`harvest(): ${recentTitles.length} recent titles loaded for topic dedup`);
  }

  for (let index = 0; index < entry.quantity; index++) {
    ctx.log(`harvest(): Processing ${index + 1}/${entry.quantity}`);

    const allKnownTitles = [...recentTitles, ...runTitles];

    // ONE random source per article: the resolver holds the fallback hierarchy, and
    // `sessionUsed` tells it what this run used, marked in Firestore or not.
    const [source] = await resolveSources({
      sources: entry.sources,
      count: 1,
      categories: entry.categories,
      admin,
      omega,
      ctx,
      sessionUsed,
    });

    if (!source) {
      ctx.log('harvest(): No source could be resolved for this article, skipping');
      continue;
    }

    const resolved = buildPromptFromSource(source, entry);

    if (allKnownTitles.length) {
      resolved.description += `\n\nTOPIC DEDUPLICATION (STRICT):\n`
        + `These articles were RECENTLY published on our blog. You MUST NOT write about the same topic, theme, or subject area as ANY of them.\n`
        + `Do NOT cover the same story from a different angle, do NOT write about the same theme with different examples, `
        + `and do NOT reuse the same primary keyword/category combination. `
        + `If a recent article covers "lifestyle tech + habits", do NOT write about "lifestyle tech + policy" — that is the SAME theme. `
        + `Pick an entirely different domain.\n`
        + `Recent articles:\n${allKnownTitles.slice(0, 25).map((t) => `- ${t}`).join('\n')}`;
    }

    ctx.log('harvest(): Resolved source', { type: source.type, title: source.title, url: source.url });

    const overrides = { ...entry.overrides };
    if (!overrides.keywords && entry.keywords.length) {
      overrides.keywords = entry.keywords;
    }

    const article = await provider.writeArticle({
      brand: entry.brand,
      description: resolved.description,
      links: entry.links,
      sourceContent: resolved.sourceContent || '',
      overrides: overrides,
    }).catch((e) => e);
    if (article instanceof Error) {
      ctx.error('harvest(): Error requesting article from provider', redactTextForLog(article));
      break;
    }

    ctx.log('harvest(): Article', article);

    const post = provider.blocksToPost?.(article.json);
    const generatedTitle = post?.title || article.title || '';

    const publishArgs = {
      brand: entry.brand,
      article,
      id: postId++,
      author: entry.author,
      postPath: entry.postPath,
      source: source.trackingData?.url,
    };
    ctx.log('harvest(): publishArgs', publishArgs);

    const uploadedPost = await provider.publishArticle(ctx, publishArgs).catch((e) => e);
    // A post has this title's address: the next article is to be about something else
    if (uploadedPost.status === 409) {
      ctx.warn('harvest(): Article not published, its address is taken', redactTextForLog(uploadedPost));
      runTitles.push(generatedTitle);
      continue;
    }
    if (uploadedPost instanceof Error) {
      ctx.error('harvest(): Error uploading post to blog', redactTextForLog(uploadedPost));
      break;
    }

    ctx.log('harvest(): Publish result', uploadedPost);

    if (generatedTitle) {
      runTitles.push(generatedTitle);
    }
    if (source.trackingData?.itemTitle) {
      runTitles.push(source.trackingData.itemTitle);
    }

    // Mark the source used ONLY for an article that published: an answer with no path did not.
    // $brand/url/text picks have no trackingData, so synthesize one for $brand
    // and recent-title dedup still sees the post.
    const trackingData = source.trackingData || {
      url: uploadedPost.slug || `brand-${postId}`,
      origin: '$brand',
    };

    if (admin && uploadedPost.path) {
      await trackContentSource(admin, {
        ...trackingData,
        usedBy: 'blog',
        brandId: entry.brand.brand.id,
        postUrl: uploadedPost.url,
        postSlug: uploadedPost.slug,
        postTitle: generatedTitle || null,
      }).catch((e) => {
        ctx.error('harvest(): Error tracking content source (non-fatal)', e);
      });
    }
  }
}

/**
 * Map a resolved source to the provider prompt shape.
 * feed/parent sources rewrite an existing article (PROMPT_SOURCE);
 * brand/url/text sources seed a fresh topic (PROMPT).
 *
 * @param {object} source - resolved source from resolveSources()
 * @param {object} entry - the blog content entry
 * @returns {{ description: string, sourceContent: string }}
 */
function buildPromptFromSource(source, entry) {
  const templateVars = {
    ...entry,
    instructions: entry.instructions,
    date: moment().format('MMMM YYYY'),
    tone: entry.tone || '',
    categories: (entry.categories || []).join(', '),
    keywords: (entry.keywords || []).join(', '),
  };

  if (source.type === 'feed' || source.type === 'parent') {
    return {
      description: powertools.template(PROMPT_SOURCE, {
        ...templateVars,
        sourceTitle: source.title,
      }),
      sourceContent: source.content || '',
    };
  }

  const suggestion = source.type === 'brand'
    ? 'Write an article about any topic that would be relevant to our website and business (it does not have to be about our company, but it can be)'
    : source.content;

  return {
    description: powertools.template(PROMPT, {
      ...templateVars,
      suggestion: suggestion,
    }),
    sourceContent: '',
  };
}
