/**
 * Newsletter generator: resolves the sources and assembles a branded, email-safe HTML
 * newsletter.
 *
 * Called by the frequent cron (and the iteration test) when a campaign has
 * `generator: 'newsletter'`. Sources are marked used in the brand's own Firestore,
 * never on the parent server, and only once the issue is generated.
 *
 * The pipeline: docs/backend/marketing-campaigns.md.
 */
const powertools = require('node-powertools');
const { stamp } = require('@omega.js/client/modules/stamp.js');

const { filterSources } = require('./lib/filter.js');
const { generateStructure } = require('./lib/structure.js');
const { generateSectionImage: generateImageSection } = require('./lib/image-illustrator.js');
const { generateSectionImage: generateSvgSection } = require('./lib/svg-illustrator.js');
const { renderNewsletter } = require('./lib/mjml-template.js');
const { emailTheme } = require('./lib/email-theme.js');

// Default illustration method. 'image' = gpt-image-2 flat-vector PNGs (default).
// 'svg' = legacy AI-authored SVG rasterized via resvg. Selected per-brand via
// marketing.newsletter.content.method.image.
const DEFAULT_IMAGE_METHOD = 'image';

function resolveSectionImageFn(newsletterConfig) {
  const method = newsletterConfig?.method?.image || DEFAULT_IMAGE_METHOD;
  return method === 'svg' ? generateSvgSection : generateImageSection;
}
const { renderMarkdown } = require('./lib/markdown-renderer.js');
const { escapeHtml, safeUrl, senderFrom } = require('../constants.js');
const { resolveTemplateVars } = require('../template-vars.js');
const { mailUtm, tagMarkdownLinks } = require('../utm.js');
const { uploadAssets, USE_CDN_URLS, REPO_OWNER, REPO_NAME } = require('./lib/image-host.js');
const { buildPublicConfig } = require('../../../routes/brand/public-config.js');
const { writeArticle, publishArticle } = require('../../../libraries/content/ghostii.js');
const { trackContentSource, resolveSources } = require('../../../libraries/content/source-resolver.js');
const { isCapturing } = require('../../capture-gate.js');
const { redactTextForLog } = require('../../../helpers/log-redaction.js');

/**
 * @param {object} omega - the @omega.js/backend instance; `ctx` is the caller's Context
 * @param {object} settings - Campaign settings from the recurring template
 * @param {string} [opts.campaignId] - The folder name in newsletter-assets
 * @param {boolean} [opts.publishArticle] - COMMIT the linked article; else it is only generated
 * @param {object} [opts.env] - The env object the capture gate reads (default the instance's)
 * @returns {object|null} `settings` with the content generated from the sources, or null if unavailable
 */
async function generate(omega, ctx, settings, opts = {}) {
  // Same convention as the marketing providers (email/marketing/index.js):
  // a default test run never starts the real pipeline. TEST_EXTENDED_MODE opts into its
  // AI calls; no test run uploads the assets or publishes the article.
  if (isCapturing(ctx, { env: opts.env })) {
    ctx.log('Newsletter generator: skipped in test mode (set TEST_EXTENDED_MODE to run the real pipeline)');
    return null;
  }

  // The switches are the caller's gate: the campaign cron asks for the newsletter role and its `recurring`
  const rawContent = omega.config?.marketing?.newsletter?.content;

  if (!rawContent) {
    ctx.log('Newsletter generator: no marketing.newsletter.content config block');
    return null;
  }

  // Content can be an array or single object (matches blog config shape)
  const [config] = powertools.arrayify(rawContent);

  if (!config) {
    ctx.log('Newsletter generator: empty content array');
    return null;
  }

  const categories = config.categories || [];

  if (!categories.length) {
    ctx.log('Newsletter generator: no categories configured');
    return null;
  }

  const admin = omega.firebase.admin;

  // Unified resolver: same picking/fallback/dedup as the blog pipeline.
  // config.sourceCount controls how many sources feed the issue (default 6).
  const resolved = await resolveSources({
    sources: config.sources || ['$parent'],
    count: config.sourceCount || 6,
    categories,
    admin,
    omega,
    ctx,
  });

  const sources = resolved
    .filter((r) => r.type === 'feed' || r.type === 'parent')
    .map((r) => toNewsletterSource(r, categories));

  if (!sources.length) {
    ctx.log('Newsletter generator: no sources available');
    return null;
  }

  const brand = omega.config?.brand;
  const ai = ctx.ai;
  const pipelineStart = Date.now();

  // 1. Filter — drop sources that don't fit the brand
  const { kept: filteredSources, scores, meta: filterMeta } = await filterSources({
    sources,
    brand,
    newsletterConfig: config,
    ai,
    ctx,
  });

  if (!filteredSources.length) {
    ctx.log('Newsletter generator: no sources passed brand-fit filter, skipping');
    return null;
  }

  ctx.log(`Newsletter generator: assembling from ${filteredSources.length} brand-fit sources (out of ${sources.length})`);

  // 2. Structure
  const structure = await generateStructure({
    sources: filteredSources,
    brand,
    newsletterConfig: config,
    ai,
    ctx,
  });

  ctx.log(`Newsletter generator: structure ready (${structure.sections.length} sections)`);

  // CDN base URL: the RESOLVED company's host, company.url
  // 'https://itwcreativeworks.com' → cdn.itwcreativeworks.com. A brand with no
  // company resolves company.url to its OWN url.
  let cdnBase = null;
  if (USE_CDN_URLS) {
    const companyUrl = omega.config?.company?.url || brand?.url;
    const cdnDomain = companyUrl && companyUrl.startsWith('http') ? new URL(companyUrl).hostname : null;

    if (cdnDomain) {
      cdnBase = `https://cdn.${cdnDomain}/newsletters`;
    }
  }

  // campaignId: the GitHub folder name, and the doc ID in production. A run pinned to
  // exactly one source takes that source's id, so re-running it overwrites the same
  // folder.
  const campaignId = opts.campaignId
    || settings?.id
    || (sources.length === 1 ? sources[0].id : null)
    || generatePushId();

  // 2. SVG illustrations + (optional) linked blog article — run CONCURRENTLY.
  //    Both are slow AI calls. The image build produces the section image URLs;
  //    the article build expands the lead section into a full blog post and
  //    returns its public URL, which we inject as a "Read more" CTA before render.
  let imagePaths = [];
  let generatedImages = null;

  const buildImages = async () => {
    const generateSectionImage = resolveSectionImageFn(config);
    generatedImages = await Promise.all(
      structure.sections.map((s) => generateSectionImage({
        imagePrompt: s.image_prompt,
        brand,
        newsletterConfig: config,
        ai,
        ctx,
      }))
    );

    // Compute image URLs from the deterministic path: no upload needed yet.
    // The URLs are based on branch + path, not commit SHA, so they're valid
    // before the commit exists. Everything uploads in one atomic commit later.
    const imgBase = cdnBase ? `${cdnBase}/${brand?.id}` : `https://raw.githubusercontent.com/${REPO_OWNER}/${REPO_NAME}/${brand?.id}`;
    imagePaths = generatedImages.map((_, i) => `${imgBase}/content/${campaignId}/section-${i + 1}.png`);

    ctx.log(`Newsletter generator: ${generatedImages.length} images rendered`);
  };

  // The linked-article build is gated by config.article.enabled and needs a lead
  // section to expand. A failure here NEVER blocks the newsletter: it resolves to
  // null and the CTA isn't injected. GENERATE always runs; PUBLISH commits the post
  // only when opts.publishArticle is true.
  const wantArticle = !!config.article?.enabled
    && Array.isArray(structure.sections)
    && structure.sections.length > 0;

  const buildArticle = async () => {
    if (!wantArticle) {
      return null;
    }

    return buildLinkedArticle({
      omega,
      ctx,
      brand,
      config,
      structure,
      sources: filteredSources,
      publish: !!opts.publishArticle,
    }).catch((e) => {
      ctx.error(`Newsletter generator: linked article failed: ${redactTextForLog(e.message)}`);
      return null;
    });
  };

  const [, articleResult] = await Promise.all([buildImages(), buildArticle()]);

  // Inject the "Read the full article" CTA onto the lead section BEFORE render,
  // but ONLY if the article was actually published. A CTA pointing to a
  // non-existent post is worse than no CTA at all.
  if (articleResult?.url && articleResult.published) {
    structure.sections[0].cta = { label: 'Read the full article', url: articleResult.url };
    ctx.log(`Newsletter generator: linked article published — ${articleResult.url}`);
  } else if (articleResult?.url) {
    ctx.log(`Newsletter generator: linked article generated (not published, CTA omitted) — ${articleResult.url}`);
  }

  // 3. MJML → HTML
  // The campaign's own sponsorships win over the config's
  const sponsorships = settings?.sponsorships || config?.sponsorships || [];

  // Tagged here, so the two copies for pasting by hand carry what the post does
  const utm = mailUtm(omega.config, { name: 'newsletter', ...resolveTemplateVars({ ...settings }, brand), kind: 'newsletter' });

  const { html, mjml } = await renderNewsletter({
    brand,
    newsletterConfig: config,
    structure,
    imagePaths,
    utm,
    sponsorships,
  });

  // 3a. Programmatic markdown view: same `structure`, walked by code (no AI), one
  //     ## block per section for Beehiiv's block editor. `summary` is a separate
  //     short recap the AI wrote during the structure step.
  const markdown = tagMarkdownLinks(renderMarkdown({
    structure,
    brand,
    imagePaths,
    sponsorships,
  }), utm);

  const summaryText = (structure.summary || '').trim();

  // 3b. Upload EVERYTHING to GitHub in one atomic commit — images + HTML +
  //     markdown + summary. Image URLs were pre-computed from the deterministic
  //     path, so the HTML already embeds the correct URLs before the commit exists.
  let assetsFolderUrl = null;
  let htmlUrl = null;
  let previewUrl = null;
  let markdownUrl = null;
  let summaryUrl = null;

  try {
    const upload = await uploadAssets({
      images: generatedImages,
      html,
      markdown,
      summary: summaryText || undefined,
      brandId: brand?.id,
      campaignId,
      subject: structure.subject,
      cdnBase,
      ctx,
    });
    assetsFolderUrl = upload.folderUrl;
    htmlUrl = upload.htmlUrl || null;
    previewUrl = upload.previewUrl || null;
    markdownUrl = upload.markdownUrl || null;
    summaryUrl = upload.summaryUrl || null;
  } catch (e) {
    ctx.error(`Newsletter generator: asset upload failed: ${redactTextForLog(e.message)}`);
  }

  // 3c. The report email's facts. The campaign send publishes the post, so the
  //     sender of the campaign mails the report once it holds the post's result.
  const report = {
    brand,
    subject: structure.subject,
    preheader: structure.preheader,
    tags: Array.isArray(structure.tags) ? structure.tags : [],
    htmlUrl,
    previewUrl,
    markdownUrl,
    summaryUrl,
    folderUrl: assetsFolderUrl,
    articles: (articleResult?.published) ? [{ title: articleResult.article?.title || structure.sections?.[0]?.title, url: articleResult.url }] : [],
    sources: sources.map(s => ({
      title: s.title || '',
      url: (s.url && s.url.startsWith('http')) ? s.url : '',
      from: s.source?.from || '',
    })),
  };

  // 4. Mark all sources used in the unified content-sources collection —
  //    only NOW that the newsletter actually generated successfully.
  if (admin) {
    for (const source of sources) {
      await trackContentSource(admin, {
        ...source.trackingData,
        usedBy: 'newsletter',
        brandId: brand?.id || '',
      }).catch((e) => {
        ctx.error(`Newsletter generator: Error tracking content source (non-fatal): ${e.message}`);
      });
    }
  }

  // Aggregate per-step metadata for telemetry / cost tracking
  const meta = {
    timestamp: new Date().toISOString(),
    totalDurationMs: Date.now() - pipelineStart,
    brand: { id: brand?.id, name: brand?.name },
    // Optional in the config, and the campaign's history refuses an undefined value
    config: {
      categories: config.categories || null,
      tone: config.tone || null,
      template: config.template || null,
    },
    sources: {
      total: sources.length,
      filtered: filteredSources.length,
      scores,
    },
    steps: {
      filter: filterMeta || null,
      structure: structure._meta || null,
      images: generatedImages.map((img, i) => ({
        section: i + 1,
        ...(img.meta || {}),
      })),
    },
    totals: aggregateTotals(filterMeta, structure._meta, generatedImages),
    // Linked blog article (when config.article.enabled is on). null if disabled or failed.
    // `published` is false when the article was generated but not committed (e.g. test mode).
    article: articleResult
      ? { url: articleResult.url, slug: articleResult.slug, path: articleResult.path, published: !!articleResult.published }
      : null,
  };

  // Public asset URLs, stamped onto the generated campaign doc by the cron. A null entry
  // means nothing was uploaded: a testing run, or a GitHub upload that failed (logged
  // above). The post's id rides the campaign's `results.newsletter`.
  const assets = {
    campaignId,
    folderUrl: assetsFolderUrl,
    htmlUrl,
    previewUrl,
    markdownUrl,
    summaryUrl,
    imageUrls: imagePaths,
    articleUrl: articleResult?.url || null,  // linked blog post (config.article.enabled), null otherwise
    tags: Array.isArray(structure.tags) ? structure.tags : [],
  };

  return {
    ...settings,
    subject: structure.subject,
    preheader: structure.preheader,
    content: '',          // legacy markdown field, unused when contentHtml is set
    contentHtml: html,    // pre-rendered email-safe HTML
    contentMarkdown: markdown,  // programmatic markdown view (per-section blocks for Beehiiv paste)
    summary: summaryText, // editorial recap (separate from preheader)
    contentTags: report.tags, // the post's topical tags, which the campaign send passes on
    report,               // the report email's facts, mailed by sendReport() after the send
    structure,            // structured copy for debugging / migration
    mjml,                 // raw MJML for debugging
    images: generatedImages, // image buffers for the iteration test to persist locally
    assets,               // GitHub asset URLs (folder, html, md, summary, images)
    meta,                 // per-step provider/model/cost/timing telemetry
    article: articleResult || null,  // full linked-article result { url, slug, path, published, article: {title, body, headerImageUrl, ...} } — null when disabled/failed
  };
}

/**
 * Expand the newsletter's lead section into a full blog article via Ghostii, and commit
 * it to the brand's website repo only when `publish`. The URL is where the post lives,
 * or WOULD live. A throw is the caller's to catch.
 * @param {object} args - `omega` and `ctx`, beside the fields below
 * @param {object} args.brand - { id, name, url, ... }
 * @param {object} args.config - marketing.newsletter.content (tone, instructions, article.author)
 * @param {object} args.structure - newsletter structure (sections[0] is the lead)
 * @param {object[]} [args.sources] - Their URLs become the article's `source` attribution
 * @param {boolean} [args.publish] - Commit the post to GitHub via admin/posts. Default false.
 * @returns {Promise<{url, slug, path, published}|null>}
 */
async function buildLinkedArticle({ omega, ctx, brand, config, structure, sources, publish }) {
  const lead = structure.sections[0] || {};
  const publicConfig = buildPublicConfig(omega.config);

  // Build the article brief from the lead section, folded with the shared
  // editorial steer (tone + instructions) so the blog post matches the
  // newsletter's voice. Ghostii expands this into a full article + hero image.
  const briefLines = [
    `Company: ${brand?.name || ''}: ${brand?.description || ''}`,
    config?.tone ? `Tone: ${config.tone}` : '',
    config?.instructions ? `Instructions: ${config.instructions}` : '',
    '',
    `Write a full blog article expanding on this topic:`,
    `Title: ${lead.title || ''}`,
    `Summary: ${lead.body || ''}`,
  ].filter(Boolean).join('\n');

  ctx.log(`Newsletter generator: building linked article for "${lead.title}"`);

  // Phase 1 — GENERATE (always)
  const article = await writeArticle({
    brand: publicConfig,
    description: briefLines,
  });

  // Compute the public URL the post WOULD live at. admin/posts slugifies the
  // title (after stripping a `blog/` prefix that titles never have), so we
  // mirror that here to derive the same slug without needing to publish.
  const slug = omega.utilities.slugify(article.title || '');
  const url = slug
    ? `${(publicConfig.brand?.url || '').replace(/\/$/, '')}/blog/${slug}`
    : null;

  // Phase 2 — PUBLISH (gated). Commit to the website repo only when asked.
  if (!publish) {
    ctx.log(`Newsletter generator: article generated but NOT published (publish=false) — would live at ${url}`);
    return { url, slug, path: null, published: false, article };
  }

  try {
    const sourceUrls = (sources || []).map(s => s.url || s.id).filter(Boolean);
    const result = await publishArticle(ctx, {
      brand: publicConfig,
      article,
      id: stamp().timestampUNIX,
      author: config?.article?.author,
      postPath: 'newsletter',
      source: sourceUrls.join(', '),
    });

    if (result?.path) {
      return { url: result.url || url, slug: result.slug || slug, path: result.path, published: true, article };
    }

    ctx.log(`Newsletter generator: publishArticle returned no path — treating as unpublished`);
  } catch (e) {
    // The post route answers GitHub's refusal in GitHub's words
    ctx.error(`Newsletter generator: publishArticle failed: ${redactTextForLog(e.message)}`);
  }

  return { url, slug, path: null, published: false, article };
}

/**
 * Mail the newsletter report to the brand's own alerts@ inbox (`sender:
 * 'internal'`), after the campaign send: whether the post went out, the asset
 * links, the linked articles and the sources. Best-effort: errors are logged,
 * never thrown, and no brand.contact.email skips it.
 *
 * @param {object} omega
 * @param {object} ctx
 * @param {object} args - generate()'s `report`
 * @param {object} [post] - The send's newsletter result ({ success, id, error })
 */
async function sendReport(omega, ctx, args, post) {
  const postOk = !!(post?.success && post.id);
  const brandDomain = omega.config?.brand?.contact?.email?.split('@')[1];

  if (!brandDomain) {
    ctx.log('Newsletter generator: report email skipped — no brand.contact.email');
    return;
  }

  const alertsEmail = senderFrom('internal', { brandName: omega.config.brand.name || '', domain: brandDomain }).email;

  try {
    const email = ctx.email;

    // The report body is hand-built markup (trustedContent below). Everything it
    // interpolates is AI-authored (subject, preheader, tags) or scraped from a source
    // (titles, URLs), so it gets escaped on the way in.
    const messageLines = [];

    // --- Status ---
    if (postOk) {
      messageLines.push(`The newsletter has been generated and published as post ${escapeHtml(post.id)}.`);
    } else {
      messageLines.push(`The newsletter has been generated but its post was not published. It needs to be manually uploaded.`);
      messageLines.push('');
      messageLines.push('<strong>Post failure reason</strong>');
      messageLines.push('<ul>');
      messageLines.push(`<li>${escapeHtml(post?.error || 'the newsletter role did not send')}</li>`);
      messageLines.push('</ul>');
    }
    messageLines.push('');

    // --- Preview button (big, prominent) ---
    if (args.previewUrl) {
      const { fillColor, fillInk } = emailTheme({ brand: omega.config.brand });
      messageLines.push(`<p style="text-align:center;margin:16px 0;"><a href="${safeUrl(args.previewUrl)}" style="display:inline-block;padding:14px 32px;background:${fillColor};color:${fillInk};text-decoration:none;border-radius:6px;font-weight:bold;font-size:16px;">Preview Newsletter</a></p>`);
      messageLines.push('');
    }

    // --- Details ---
    messageLines.push('<strong>Newsletter details</strong>');
    messageLines.push('<ul>');
    messageLines.push(`<li>Subject: ${escapeHtml(args.subject)}</li>`);
    messageLines.push(`<li>Preheader: ${escapeHtml(args.preheader || '(none)')}</li>`);
    if (args.tags?.length) {
      messageLines.push(`<li>Tags: ${escapeHtml(args.tags.join(', '))}</li>`);
    }
    messageLines.push('</ul>');
    messageLines.push('');

    // --- Full HTML ---
    if (args.htmlUrl) {
      messageLines.push('<strong>Full HTML</strong> — one-shot paste into Beehiiv');
      messageLines.push('<ul>');
      messageLines.push(`<li><a href="${safeUrl(args.htmlUrl)}">View raw HTML</a></li>`);
      messageLines.push('</ul>');
      messageLines.push('');
    }

    // --- Markdown ---
    if (args.markdownUrl) {
      messageLines.push('<strong>Per-section markdown</strong> — paste as separate blocks, ads between');
      messageLines.push('<ul>');
      messageLines.push(`<li><a href="${safeUrl(args.markdownUrl)}">View markdown</a></li>`);
      messageLines.push('</ul>');
      messageLines.push('');
    }

    // --- Summary ---
    if (args.summaryUrl) {
      messageLines.push('<strong>Summary</strong> — 2-3 sentence recap');
      messageLines.push('<ul>');
      messageLines.push(`<li><a href="${safeUrl(args.summaryUrl)}">View summary</a></li>`);
      messageLines.push('</ul>');
      messageLines.push('');
    }

    // --- Linked articles (only published ones) ---
    if (args.articles?.length) {
      messageLines.push('<strong>Linked articles</strong>');
      messageLines.push('<ul>');
      for (const article of args.articles) {
        messageLines.push(`<li><a href="${safeUrl(article.url)}">${escapeHtml(article.title || 'Article')}</a></li>`);
      }
      messageLines.push('</ul>');
      messageLines.push('');
    }

    // --- Sources ---
    if (args.sources?.length) {
      messageLines.push(`<strong>Sources</strong> — ${args.sources.length} used`);
      messageLines.push('<ul>');
      for (const source of args.sources) {
        const label = escapeHtml(source.title || source.url || 'Untitled');
        let fromLabel = '';
        if (source.from) {
          try { fromLabel = ` (${escapeHtml(new URL(source.from).hostname)})`; } catch { fromLabel = ` (${escapeHtml(source.from)})`; }
        }
        if (source.url) {
          messageLines.push(`<li><a href="${safeUrl(source.url)}">${label}</a>${fromLabel}</li>`);
        } else {
          messageLines.push(`<li>${label}${fromLabel}</li>`);
        }
      }
      messageLines.push('</ul>');
      messageLines.push('');
    }

    // --- All assets ---
    if (args.folderUrl) {
      messageLines.push('<strong>All assets</strong> — full GitHub archive');
      messageLines.push('<ul>');
      messageLines.push(`<li><a href="${safeUrl(args.folderUrl)}">Browse folder</a></li>`);
      messageLines.push('</ul>');
    }

    await email.send({
      sender: 'internal',
      to: alertsEmail,
      copy: false,
      subject: postOk ? `Newsletter generated: "${args.subject}"` : `Newsletter ready for manual upload: "${args.subject}"`,
      template: 'card',
      categories: ['marketing/newsletter-report'],
      // Body is first-party markup built above; its AI/scraped values are escaped.
      trustedContent: true,
      data: {
        email: {
          preview: postOk ? 'Newsletter generated and published' : 'Post not published: newsletter awaiting manual upload',
        },
        content: {
          title: postOk ? 'Newsletter Generated' : 'Newsletter Ready for Manual Upload',
          message: messageLines.join('\n'),
        },
      },
    });

    ctx.log(`Newsletter generator: report email sent to ${alertsEmail}`);
  } catch (e) {
    ctx.error(`Newsletter generator: report email failed — ${e.message}`);
  }
}

/**
 * Sum tokens + cost across all steps (filter, structure, all SVGs).
 */
function aggregateTotals(filterMeta, structureMeta, images) {
  let inputTokens = 0;
  let outputTokens = 0;
  let totalCost = 0;
  let aiCalls = 0;

  const collect = (m) => {
    if (!m?.tokens) return;
    inputTokens += m.tokens.input?.count || 0;
    outputTokens += m.tokens.output?.count || 0;
    totalCost += m.tokens.total?.price || 0;
    aiCalls++;
  };

  collect(filterMeta);
  collect(structureMeta);

  for (const img of images || []) {
    collect(img.meta);
  }

  return {
    aiCalls,
    inputTokens,
    outputTokens,
    totalTokens: inputTokens + outputTokens,
    totalCostUSD: Number(totalCost.toFixed(4)),
  };
}


/**
 * Map a resolved source (from resolveSources) to the newsletter item shape
 * the structure generator expects. Parent items already arrive in that shape
 * from the parent server; feed items get normalized.
 *
 * @param {object} resolved - resolved source ({ type, id, title, url, content, feedUrl?, raw, trackingData })
 * @param {string[]} categories - the entry's configured categories
 * @returns {object} newsletter source record (+ trackingData for used-marking)
 */
function toNewsletterSource(resolved, categories) {
  if (resolved.type === 'parent') {
    return { ...resolved.raw, trackingData: resolved.trackingData };
  }

  // feed item
  let hostname = '';
  try { hostname = new URL(resolved.feedUrl).hostname; } catch (e) { /* ignore */ }

  return {
    id: resolved.id,
    title: resolved.title,
    subject: resolved.title,
    category: (categories && categories[0]) || '',
    categories: categories || [],
    url: resolved.url,
    source: {
      from: hostname,
      subject: resolved.title,
      content: resolved.content,
    },
    ai: null,
    trackingData: resolved.trackingData,
  };
}

/**
 * Generate a 20-character Firebase push ID (RTDB-style).
 *
 * Format: 20 chars, starts with a timestamp-encoded prefix, lexicographically
 * sortable by creation time. Matches the ID scheme used by Firebase Realtime
 * Database `.push()` and by ITW's `newsletter-sources/{id}`.
 *
 * Used when no real `marketing-campaigns/{id}` doc exists yet — typically only
 * the iteration test. Production cron passes the actual Firestore ID.
 *
 * Algorithm reference: https://gist.github.com/mikelehen/3596a30bd69384624c11
 */
let _lastPushTime = 0;
const _lastRandChars = [];
const PUSH_CHARS = '-0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_abcdefghijklmnopqrstuvwxyz';

function generatePushId() {
  let now = Date.now();
  const duplicateTime = (now === _lastPushTime);
  _lastPushTime = now;

  const timeStampChars = new Array(8);
  for (let i = 7; i >= 0; i--) {
    timeStampChars[i] = PUSH_CHARS.charAt(now % 64);
    now = Math.floor(now / 64);
  }

  let id = timeStampChars.join('');

  if (!duplicateTime) {
    for (let i = 0; i < 12; i++) {
      _lastRandChars[i] = Math.floor(Math.random() * 64);
    }
  } else {
    // Increment to ensure monotonicity within the same millisecond
    let i = 11;
    for (; i >= 0 && _lastRandChars[i] === 63; i--) {
      _lastRandChars[i] = 0;
    }
    if (i >= 0) {
      _lastRandChars[i]++;
    }
  }

  for (let i = 0; i < 12; i++) {
    id += PUSH_CHARS.charAt(_lastRandChars[i]);
  }

  return id;
}

module.exports = { generate, generatePushId, sendReport };
