/**
 * Newsletter generation iteration test. FIXTURE mode (default): renders test/fixtures/email/<template>.json through the active
 * template, no AI, no fetch, $0; the fixture is NEWSLETTER_FIXTURE, else
 * NEWSLETTER_TEMPLATE's, else the brand's template's, else 'clean'.
 * AI PIPELINE (TEST_EXTENDED_MODE=1): real parent sources through structure → SVG →
 * MJML, uploading to GitHub and drafting in Beehiiv like the production cron; needs
 * OMEGA_ADMIN_KEY, a parent URL and OPENAI_API_KEY, the default AI provider's key.
 * Output: <projectRoot>/.temp/newsletter/run-<timestamp>/. The env switches
 * (docs/backend/ghostii.md lists most) also include NEWSLETTER_THEME_ONLY,
 * _REUSE_RUN, _LIMIT, _CLAIM, _RELEASE, _PROVIDER_STRUCTURE, _PROVIDER_SVG and
 * _BEEHIIV_UPLOAD, each read below where it applies.
 */
const path = require('path');
const { execSync } = require('child_process');
const fetch = require('wonderful-fetch');
const jetpack = require('fs-jetpack');
const sharp = require('sharp');
const assert = require('node:assert/strict');
const { test, emulator, SUITE_TIMEOUT } = require('@omega.js/backend/test');

// The whole file's timeout: AI structure + image generation + GitHub upload + Beehiiv draft. The
// test ALWAYS runs: the fixture render by default (fast, free, deterministic),
// the full AI pipeline under TEST_EXTENDED_MODE=1, and the other modes
// (FIXTURE, THEME_ONLY, RELEASE, PEEK) opt-in via env.
test('Generate a newsletter preview (fixture by default, full AI pipeline with TEST_EXTENDED_MODE)', { timeout: SUITE_TIMEOUT }, async (t) => {
  const { omega, ctx, config } = await emulator();
  const env = process.env;

  // --- Apply env overrides into newsletterConfig ---
  // Newsletter config lives under marketing.newsletter.content (array or object).
  const rawContent = config.marketing?.newsletter?.content;
  const contentEntry = Array.isArray(rawContent) ? rawContent[0] : rawContent;
  const newsletterConfig = JSON.parse(JSON.stringify(contentEntry || {}));

  if (env.NEWSLETTER_PROVIDER_STRUCTURE) {
    newsletterConfig.provider = { ...(newsletterConfig.provider || {}), structure: env.NEWSLETTER_PROVIDER_STRUCTURE };
  }
  if (env.NEWSLETTER_PROVIDER_SVG) {
    newsletterConfig.provider = { ...(newsletterConfig.provider || {}), svg: env.NEWSLETTER_PROVIDER_SVG };
  }
  if (env.NEWSLETTER_TEMPLATE) {
    newsletterConfig.template = env.NEWSLETTER_TEMPLATE;
  }

  // --- Build the output dir ---
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').replace(/-(\d{3})Z$/, '');
  // .temp lives at the CONSUMER PROJECT ROOT (e.g. somiibo-backend/.temp), not
  // inside functions/: every project's transient cache directory sits at the
  // repo root.
  const outRoot = path.join(process.cwd(), '..', '.temp', 'newsletter');
  const runDir = path.join(outRoot, `run-${stamp}`);
  const claimedFile = path.join(outRoot, '.claimed.json');

  jetpack.dir(runDir);

  // --- Release mode (early return) ---
  if (env.NEWSLETTER_RELEASE) {
    const released = await releaseAll(claimedFile);
    console.log(`Released ${released} previously claimed source(s) back to ready`);
    return;
  }

  // Fixture mode, the default: render test/fixtures/email/{name}.json directly,
  // the name from NEWSLETTER_FIXTURE, NEWSLETTER_TEMPLATE, the brand template,
  // then 'clean'. An explicit NEWSLETTER_FIXTURE wins even in EXTENDED mode;
  // NEWSLETTER_THEME_ONLY (prior AI output, no AI) is decided below.
  if (env.NEWSLETTER_THEME_ONLY) {
    // Fall through to the theme-only block below.
  } else if (!env.TEST_EXTENDED_MODE || env.NEWSLETTER_FIXTURE) {
    const requestedFixture = (env.NEWSLETTER_FIXTURE || env.NEWSLETTER_TEMPLATE || newsletterConfig.template || 'clean')
      .replace(/^fixture:/, '');
    const fixturePath = path.join(__dirname, '..', '..', 'fixtures', 'email', `${requestedFixture}.json`);

    assert.ok(jetpack.exists(fixturePath), `Fixture not found: ${fixturePath}. Available fixtures: ${jetpack.list(path.join(__dirname, '..', '..', 'fixtures', 'email')).filter((f) => f.endsWith('.json')).join(', ')}. Every registered template should ship a matching fixture in test/fixtures/email/.`);

    const structure = jetpack.read(fixturePath, 'json');

    assert.ok(structure, `Fixture ${requestedFixture}.json failed to parse as JSON`);

    // Pin the template to the fixture name: fixtures are authored for a
    // specific template's content shape, so this prevents the obvious bug
    // of "render the field-report fixture through the clean template".
    // Explicit NEWSLETTER_TEMPLATE override is still honored above.
    if (!env.NEWSLETTER_TEMPLATE) {
      newsletterConfig.template = requestedFixture;
    }

    const { renderNewsletter } = require('../../../dist/omega/libraries/email/generators/lib/mjml-template.js');
    const { renderMarkdown } = require('../../../dist/omega/libraries/email/generators/lib/markdown-renderer.js');

    const renderStart = Date.now();
    const { html, mjml, template: templateName } = await renderNewsletter({
      brand: config.brand,
      newsletterConfig,
      structure,
      imagePaths: [],
      campaign: `fixture-${requestedFixture}`,
    });
    // Force the template metadata onto structure so renderMarkdown picks
    // the right body strategy (fixtures don't carry _meta on their own).
    Object.defineProperty(structure, '_meta', {
      enumerable: false,
      configurable: true,
      value: { template: templateName },
    });
    const markdown = renderMarkdown({
      structure,
      brand: config.brand,
      imagePaths: [],
    });
    const renderMs = Date.now() - renderStart;

    const previewPath = path.join(runDir, 'newsletter.html');
    jetpack.write(previewPath, html);
    jetpack.write(path.join(runDir, 'newsletter.md'), markdown);
    if (structure.summary) {
      jetpack.write(path.join(runDir, 'summary.md'), `${structure.summary}\n`);
    }
    jetpack.write(path.join(runDir, 'newsletter.mjml'), mjml || '');
    jetpack.write(path.join(runDir, 'structure.json'), JSON.stringify(structure, null, 2));
    jetpack.write(path.join(runDir, 'metadata.json'), JSON.stringify({
      mode: 'fixture',
      fixture: requestedFixture,
      template: templateName,
      renderMs,
      tags: structure.tags || [],
      timestamp: new Date().toISOString(),
    }, null, 2));

    console.log(`\n[fixture=${requestedFixture}] Rendered in ${renderMs}ms using template: ${templateName}`);
    console.log(`[fixture=${requestedFixture}] Preview: ${previewPath}`);
    console.log(`[fixture=${requestedFixture}] Markdown: ${path.join(runDir, 'newsletter.md')}`);
    console.log(`[fixture=${requestedFixture}] (Set TEST_EXTENDED_MODE=1 to switch to the full AI pipeline.)`);

    if (env.NEWSLETTER_OPEN === '1' && process.platform === 'darwin') {
      try { execSync(`open "${previewPath}"`); } catch (e) { /* no-op */ }
    }

    assert.ok(html.includes('<html'), 'Rendered HTML');
    assert.ok(markdown.includes('# '), 'Rendered markdown has a heading');
    return;
  }

  // --- Theme-only mode (early return) ---
  // Reuse a previous run's structure.json + PNGs to re-render MJML/HTML only.
  // Sub-second iteration on layout / theme tokens with no AI cost.
  if (env.NEWSLETTER_THEME_ONLY) {
    const sourceRun = resolveReuseRun({
      outRoot,
      explicit: env.NEWSLETTER_REUSE_RUN,
    });

    assert.ok(sourceRun, 'Found a previous run to reuse (set NEWSLETTER_REUSE_RUN=run-<stamp> if needed)');

    console.log(`[theme-only] reusing structure + images from: ${path.basename(sourceRun)}`);

    const structure = jetpack.read(path.join(sourceRun, 'structure.json'), 'json');

    assert.ok(structure?.sections?.length, 'Previous run has a valid structure.json');

    // Copy section PNGs from previous run into this run's dir so paths resolve
    const imagePaths = [];

    for (let i = 0; i < structure.sections.length; i++) {
      const filename = `section-${i + 1}.png`;
      const srcPath = path.join(sourceRun, filename);

      if (jetpack.exists(srcPath)) {
        jetpack.copy(srcPath, path.join(runDir, filename));
        imagePaths.push(`./${filename}`);
      } else {
        imagePaths.push(null);
      }
    }

    const { renderNewsletter } = require('../../../dist/omega/libraries/email/generators/lib/mjml-template.js');
    const { renderMarkdown } = require('../../../dist/omega/libraries/email/generators/lib/markdown-renderer.js');

    const renderStart = Date.now();
    const { html, mjml, template: templateName } = await renderNewsletter({
      brand: config.brand,
      newsletterConfig,
      structure,
      imagePaths,
      campaign: `theme-only-${stamp}`,
    });
    // Force the template metadata onto structure so renderMarkdown picks
    // the right body strategy (reused structures may have lost _meta).
    Object.defineProperty(structure, '_meta', {
      enumerable: false,
      configurable: true,
      value: { template: templateName },
    });
    const markdown = renderMarkdown({
      structure,
      brand: config.brand,
      imagePaths,
    });
    const renderMs = Date.now() - renderStart;

    const previewPath = path.join(runDir, 'newsletter.html');
    jetpack.write(previewPath, html);
    jetpack.write(path.join(runDir, 'newsletter.md'), markdown);
    if (structure.summary) {
      jetpack.write(path.join(runDir, 'summary.md'), `${structure.summary}\n`);
    }
    jetpack.write(path.join(runDir, 'newsletter.mjml'), mjml || '');
    jetpack.write(path.join(runDir, 'structure.json'), JSON.stringify(structure, null, 2));
    jetpack.write(path.join(runDir, 'metadata.json'), JSON.stringify({
      mode: 'theme-only',
      reusedFrom: path.basename(sourceRun),
      template: templateName,
      renderMs,
      tags: structure.tags || [],
      timestamp: new Date().toISOString(),
    }, null, 2));

    console.log(`\n[theme-only] Rendered in ${renderMs}ms using template: ${templateName}`);
    console.log(`[theme-only] Preview: ${previewPath}`);

    // Optional: upload to Beehiiv as a draft
    if (env.NEWSLETTER_BEEHIIV_UPLOAD) {
      await uploadDraftToBeehiiv({
        html,
        structure,
        config,
        ctx: console,
        runDir,
      });
    }

    if (env.NEWSLETTER_OPEN === '1' && process.platform === 'darwin') {
      try { execSync(`open "${previewPath}"`); } catch (e) { /* no-op */ }
    }

    assert.ok(html.includes('<html'), 'Rendered HTML');
    return;
  }

  // AI pipeline (TEST_EXTENDED_MODE): the real parent server and AI providers.
  // The parent URL comes from omega.getParentApiUrl(), the production helper
  // (it inserts `api.`), or PARENT_API_URL verbatim. A NEWSLETTER_SOURCE skips
  // both the URL and the fetch: the generator's resolveSources handles it.
  let sources = [];

  if (!env.NEWSLETTER_SOURCE) {
    const parentUrl = env.PARENT_API_URL || omega.getParentApiUrl();
    assert.ok(parentUrl, 'PARENT_API_URL (env) or a resolved company.url must be set for the AI pipeline. Set TEST_EXTENDED_MODE=1 to run it, or omit TEST_EXTENDED_MODE for the fast fixture preview.');

    // --- Peek mode (early return) ---
    if (env.NEWSLETTER_PEEK) {
      const peeked = await peekSources({
        parentUrl,
        categories: newsletterConfig.categories || [],
        limit: parseInt(env.NEWSLETTER_LIMIT, 10) || 10,
        key: env.OMEGA_ADMIN_KEY,
      });

      console.log(`\nPeek mode: ${peeked.length} ready source(s):\n`);
      peeked.forEach((s, i) => {
        const raw = s.source || {};
        const cats = (s.categories || []).join(', ') || s.category || '(none)';
        console.log(`[${i + 1}] ${s.id}`);
        console.log(`    Categories: ${cats}`);
        console.log(`    From:       ${raw.from || s.from || '(unknown)'}`);
        console.log(`    Subject:    ${raw.subject || s.subject || '(none)'}`);
        console.log(`    Headline:   ${s.ai?.headline || '(none, not yet AI-processed)'}`);
        console.log('');
      });

      assert.ok(true, `Peeked ${peeked.length} sources`);
      return;
    }

    // --- Fetch sources ---
    const claim = !!env.NEWSLETTER_CLAIM;
    sources = await fetchSourcesForRun({
      parentUrl,
      newsletterConfig,
      brandId: config.brand?.id,
      sourceId: env.NEWSLETTER_SOURCE_ID,
      key: env.OMEGA_ADMIN_KEY,
      claim,
    });

    if (sources.length === 0) {
      return t.skip('No ready newsletter sources available on parent server (environmental)');
    }

    if (claim && !env.NEWSLETTER_SOURCE_ID) {
      appendClaimed(claimedFile, sources.map((s) => s.id));
    }
  }

  // Force `newsletter.enabled: true` and put the per-run overrides on
  // omega.config: the iteration test IS the explicit trigger, driving the
  // generator directly. Mutating omega.config is safe because every suite
  // file runs in its own process.
  omega.config.marketing = {
    ...(omega.config.marketing || {}),
    newsletter: {
      ...(omega.config.marketing?.newsletter || {}),
      enabled: true,
      content: newsletterConfig,
    },
  };

  // --- Run the production generator ---
  const generator = require('../../../dist/omega/libraries/email/generators/newsletter.js');

  // EXTENDED mirrors the production cron: the GitHub upload and the Beehiiv
  // draft always happen. The one exception is PUBLISHING the linked article:
  // it is generated, but committed only under NEWSLETTER_CREATE_ARTICLE=1.

  // The campaignId becomes the GitHub folder name. Either pinned via env
  // (for repeatable iteration on the same folder) or auto-generated by
  // newsletter.generate() in Firestore auto-ID shape.
  const campaignId = env.NEWSLETTER_CAMPAIGN_ID || undefined;

  console.log(`[extended] uploading to itw-creative-works/newsletter-assets/${config.brand?.id}/${campaignId || '<auto-id>'}/ + Beehiiv draft`);

  // NEWSLETTER_SOURCE ('$feed:<url>' or '$parent') replaces the configured sources[].
  // Without it the issue is written from exactly the parent sources fetched above: the
  // generator asks the parent itself, whose list alone is answered with them.
  if (env.NEWSLETTER_SOURCE) {
    newsletterConfig.sources = [env.NEWSLETTER_SOURCE];
  } else {
    const realFetch = globalThis.fetch;

    newsletterConfig.sources = ['$parent'];
    newsletterConfig.sourceCount = sources.length;
    t.mock.method(globalThis, 'fetch', (url, init) => (new URL(url).pathname.endsWith('/newsletter-sources')
      ? Promise.resolve(Response.json({ sources }))
      : realFetch(url, init)));
  }

  // NEWSLETTER_NO_IMAGES pays for no image: each section gets a blank one
  if (env.NEWSLETTER_NO_IMAGES) {
    const png = await sharp({ create: { width: 1, height: 1, channels: 3, background: '#ffffff' } }).png().toBuffer();

    newsletterConfig.method = { ...(newsletterConfig.method || {}), image: 'image' };
    t.mock.method(ctx.ai, 'image', async () => ({ png }));
  }

  const result = await generator.generate(
    omega,
    ctx,
    { name: `${config.brand?.name || 'Brand'} Newsletter: Iteration ${stamp}` },
    {
      // The article is GENERATED whenever the brand's config.article.enabled is on
      // (exercises the Ghostii write + URL/CTA path), but only PUBLISHED to the
      // website repo when you opt in with NEWSLETTER_CREATE_ARTICLE=1. Default
      // test run generates but does not commit a real post.
      publishArticle: !!env.NEWSLETTER_CREATE_ARTICLE,
      campaignId,
    }
  );

  assert.ok(result, 'Generator returned a result');
  assert.ok(result.contentHtml, 'Generator returned contentHtml');
  assert.ok(result.contentMarkdown, 'Generator returned contentMarkdown');
  assert.ok(result.structure?.sections?.length >= 2, 'Has at least 2 sections');

  // Regression guard: with NEWSLETTER_CREATE_ARTICLE=1 the linked article
  // must actually PUBLISH (commit to the website repo) and the CTA must be
  // injected: a generate-only run masks a publish that fails silently inside
  // buildLinkedArticle's try/catch.
  if (env.NEWSLETTER_CREATE_ARTICLE && result.article) {
    assert.strictEqual(result.article.published, true, `Linked article must be published when NEWSLETTER_CREATE_ARTICLE=1 (url: ${result.article.url})`);
    assert.strictEqual(result.structure.sections[0]?.cta?.url, result.article.url, 'Lead section CTA must point at the published article');
  }

  // --- Write outputs ---
  // Each section's image, for a local look and for NEWSLETTER_THEME_ONLY to reuse
  result.images.forEach((image, index) => {
    jetpack.write(path.join(runDir, `section-${index + 1}.png`), image.png);
    if (image.svg) {
      jetpack.write(path.join(runDir, `section-${index + 1}.svg`), image.svg);
    }
  });

  const previewPath = path.join(runDir, 'newsletter.html');
  jetpack.write(previewPath, result.contentHtml);
  jetpack.write(path.join(runDir, 'newsletter.md'), result.contentMarkdown);
  if (result.summary) {
    jetpack.write(path.join(runDir, 'summary.md'), `${result.summary}\n`);
  }
  jetpack.write(path.join(runDir, 'structure.json'), JSON.stringify(result.structure, null, 2));
  jetpack.write(path.join(runDir, 'newsletter.mjml'), result.mjml || '');
  jetpack.write(path.join(runDir, 'metadata.json'), JSON.stringify({
    ...(result.meta || {}),
    tags: result.contentTags || [],
    assets: result.assets || null,
  }, null, 2));

  // Linked blog article (when content.article.enabled). Save the full Ghostii
  // output + the computed URL so you can review what would be published, both
  // the raw JSON and a readable markdown view of the article body.
  if (result.article?.article) {
    const a = result.article.article;
    jetpack.write(path.join(runDir, 'article.json'), JSON.stringify(result.article, null, 2));
    jetpack.write(path.join(runDir, 'article.md'), [
      `# ${a.title || ''}`,
      '',
      `> ${a.description || ''}`,
      '',
      `**URL:** ${result.article.url || '(none)'}`,
      `**Published:** ${result.article.published ? 'yes' : 'no (generate-only)'}`,
      a.headerImageUrl ? `**Header image:** ${a.headerImageUrl}` : '',
      a.categories?.length ? `**Categories:** ${a.categories.join(', ')}` : '',
      a.keywords?.length ? `**Keywords:** ${a.keywords.join(', ')}` : '',
      '',
      '---',
      '',
      a.body || '',
    ].filter(line => line !== undefined).join('\n'));
  }

  console.log(`\nNewsletter preview written: ${previewPath}`);
  console.log(`Subject:   ${result.subject}`);
  console.log(`Preheader: ${result.preheader}`);
  console.log(`Sections:  ${result.structure.sections.length}`);
  if (result.article?.article) {
    console.log(`Article:   "${result.article.article.title}" → ${result.article.url} (${result.article.published ? 'published' : 'generate-only'})`);
    console.log(`           ${path.join(runDir, 'article.md')}`);
  }
  if (result.meta?.totals) {
    const t = result.meta.totals;
    console.log(`\nRun summary:`);
    console.log(`  Total duration: ${(result.meta.totalDurationMs / 1000).toFixed(1)}s`);
    console.log(`  AI calls:       ${t.aiCalls}`);
    console.log(`  Tokens:         ${t.inputTokens} in / ${t.outputTokens} out (${t.totalTokens} total)`);
    console.log(`  Cost:           $${t.totalCostUSD}`);
    console.log(`  Filter:    provider=${result.meta.steps.filter?.provider} model=${result.meta.steps.filter?.model} (${result.meta.steps.filter?.durationMs}ms)`);
    console.log(`  Structure: provider=${result.meta.steps.structure?.provider} model=${result.meta.steps.structure?.model} (${result.meta.steps.structure?.durationMs}ms)`);
    for (const img of result.meta.steps.images || []) {
      console.log(`  Image ${img.section}:  provider=${img.provider} model=${img.model} (${img.durationMs}ms${img.fallback ? ', FALLBACK' : ''})`);
    }
  }

  // --- Auto-open in browser (macOS) ---
  if (env.NEWSLETTER_OPEN === '1' && process.platform === 'darwin') {
    try {
      execSync(`open "${previewPath}"`);
    } catch (e) {
      console.warn('Failed to auto-open preview:', e.message);
    }
  }
});

/**
 * Upload the rendered HTML to Beehiiv as a draft post (never sends). Uses the
 * v2 Posts API directly so it works against the test's stub omega.
 *
 * Writes the Beehiiv response to {runDir}/beehiiv-upload.json for inspection.
 *
 * Required env: BEEHIIV_API_KEY
 * Required config: marketing.newsletter.providers.beehiiv.publicationId (or we fuzzy-match by brand name)
 */
async function uploadDraftToBeehiiv({ html, structure, config, runDir }) {
  const apiKey = process.env.BEEHIIV_API_KEY;

  if (!apiKey) {
    console.warn('[beehiiv] Skipping upload — BEEHIIV_API_KEY not set');
    return;
  }

  const BASE_URL = 'https://api.beehiiv.com/v2';
  const headers = { 'Authorization': `Bearer ${apiKey}` };

  // Resolve publication ID — config first, then fuzzy-match by brand name
  let publicationId = config?.marketing?.newsletter?.providers?.beehiiv?.publicationId;
  const brandName = config?.brand?.name;

  if (!publicationId && brandName) {
    try {
      const pubs = await fetch(`${BASE_URL}/publications?limit=100`, {
        response: 'json',
        headers,
        timeout: 10000,
      });
      const brandLower = brandName.toLowerCase();
      const matched = (pubs.data || []).find((p) =>
        p.name.toLowerCase() === brandLower
        || p.name.toLowerCase().includes(brandLower)
        || brandLower.includes(p.name.toLowerCase())
      );
      publicationId = matched?.id;
    } catch (e) {
      console.error('[beehiiv] Publication lookup failed:', e.message);
    }
  }

  if (!publicationId) {
    console.warn(`[beehiiv] Skipping upload — could not resolve publication ID (brand=${brandName})`);
    return;
  }

  // Build the post — always draft from the test (never sends)
  const body = {
    title: structure.subject || `Newsletter ${new Date().toISOString()}`,
    status: 'draft',
    body_content: html,
    email_settings: {
      subject_line: structure.subject,
      preview_text: structure.preheader || '',
    },
  };

  console.log(`[beehiiv] Uploading draft to publication ${publicationId}...`);

  try {
    const data = await fetch(`${BASE_URL}/publications/${publicationId}/posts`, {
      method: 'post',
      response: 'json',
      headers,
      timeout: 30000,
      body,
    });

    if (data.data?.id) {
      const editUrl = `https://app.beehiiv.com/posts/${data.data.id}`;
      console.log(`[beehiiv] ✓ Draft uploaded: ${data.data.id}`);
      console.log(`[beehiiv]   Edit at: ${editUrl}`);
      jetpack.write(path.join(runDir, 'beehiiv-upload.json'), JSON.stringify({
        publicationId,
        postId: data.data.id,
        editUrl,
        status: 'draft',
        uploadedAt: new Date().toISOString(),
        response: data.data,
      }, null, 2));
    } else {
      console.error('[beehiiv] Upload returned no post ID:', JSON.stringify(data));
    }
  } catch (e) {
    console.error('[beehiiv] Upload failed:', e.message);
  }
}

// --- Helpers ---

/**
 * GET /newsletter/sources without claiming (claimFor omitted).
 */
async function peekSources({ parentUrl, categories, limit, key }) {
  if (!categories.length) {
    // Dual-send like source-resolver: header for new-stack parents, legacy
    // query field for BEM parents
    const data = await fetch(`${parentUrl}/newsletter-sources`, {
      method: 'get',
      response: 'json',
      timeout: 15000,
      headers: { 'omega-admin-key': key },
      query: { limit, backendManagerKey: key },
    });

    return data.sources || [];
  }

  const all = [];
  for (const category of categories) {
    const data = await fetch(`${parentUrl}/newsletter-sources`, {
      method: 'get',
      response: 'json',
      timeout: 15000,
      headers: { 'omega-admin-key': key },
      query: { category, limit, backendManagerKey: key },
    });

    all.push(...(data.sources || []));
  }

  return all;
}

/**
 * Fetch sources for an actual generation run. Either:
 *   - A specific source by id — preview only, NO claim (iterate repeatedly on the same source)
 *   - Or N per category. Fetches WITHOUT claiming by default (claim=false), so runs are
 *     repeatable; pass claim=true (NEWSLETTER_CLAIM=1) to atomically claim/consume them.
 *
 * When NEWSLETTER_SOURCE_ID is set, we look the source up in any status
 * (ready, claimed, used) so you can keep iterating on it across runs without
 * the parent server's claim mechanism marking it consumed.
 */
async function fetchSourcesForRun({ parentUrl, newsletterConfig, brandId, sourceId, key, claim = false }) {
  if (sourceId) {
    // Peek across ALL ready sources (no claim). Search broadly first, then
    // fall back to any-status if needed. We never call claimFor with sourceId
    // so the source stays available for future runs.
    const all = await peekSources({
      parentUrl,
      categories: newsletterConfig.categories || [],
      limit: 100,
      key,
    });

    const match = all.find((s) => s.id === sourceId);

    if (match) {
      console.log(`[source-id-mode] Found ${sourceId} in ready pool, using WITHOUT claiming (iteration mode)`);
      return [match];
    }

    // Not in ready pool — could be already claimed/used. Try the broad endpoint without category filter.
    const broad = await peekSources({
      parentUrl,
      categories: [],
      limit: 100,
      key,
    });
    const matchBroad = broad.find((s) => s.id === sourceId);

    if (matchBroad) {
      console.log(`[source-id-mode] Found ${sourceId} (outside configured categories), using WITHOUT claiming`);
      return [matchBroad];
    }

    throw new Error(`Source ${sourceId} not found. It may have been used (status: used) or never existed.`);
  }

  // Normal: claim N per category
  const categories = newsletterConfig.categories || [];

  if (!categories.length) {
    throw new Error('marketing.newsletter.content.categories must have at least one entry');
  }

  const all = [];
  for (const category of categories) {
    // claimFor is what tells the parent server to mark sources consumed. Omit it
    // (claim=false) to fetch the same sources without claiming them.
    const query = { category, limit: 3, backendManagerKey: key };
    if (claim) {
      query.claimFor = brandId;
    }

    const data = await fetch(`${parentUrl}/newsletter-sources`, {
      method: 'get',
      response: 'json',
      timeout: 15000,
      headers: { 'omega-admin-key': key },
      query,
    });
    all.push(...(data.sources || []));
  }

  return all;
}

/**
 * Find a previous run directory to reuse for theme-only iteration.
 * Either honors NEWSLETTER_REUSE_RUN explicitly, or picks the most recent
 * run-* directory under outRoot. Skips the current in-progress run dir.
 */
function resolveReuseRun({ outRoot, explicit }) {
  if (explicit) {
    const candidate = path.join(outRoot, explicit);
    return jetpack.exists(candidate) ? candidate : null;
  }

  if (!jetpack.exists(outRoot)) {
    return null;
  }

  const entries = jetpack.list(outRoot) || [];
  const runs = entries
    .filter((name) => name.startsWith('run-'))
    .map((name) => ({ name, full: path.join(outRoot, name) }))
    .filter((r) => {
      // Must contain a structure.json to be reusable
      return jetpack.exists(path.join(r.full, 'structure.json')) === 'file';
    })
    .sort((a, b) => (a.name < b.name ? 1 : -1));

  return runs[0]?.full || null;
}

function appendClaimed(claimedFile, ids) {
  const existing = jetpack.exists(claimedFile) ? jetpack.read(claimedFile, 'json') || [] : [];
  const stamped = ids.map((id) => ({ id, claimedAt: Math.round(Date.now() / 1000) }));
  jetpack.write(claimedFile, [...existing, ...stamped]);
}

async function releaseAll(claimedFile) {
  if (!jetpack.exists(claimedFile)) {
    return 0;
  }

  const entries = jetpack.read(claimedFile, 'json') || [];

  if (!entries.length) {
    return 0;
  }

  const saPath = process.env.PARENT_SERVICE_ACCOUNT_PATH;

  if (!saPath) {
    throw new Error('PARENT_SERVICE_ACCOUNT_PATH env var is required for release. Point it at the parent project service-account.json.');
  }

  // Lazy-require firebase-admin
  const admin = require('firebase-admin');

  if (!admin.apps.length) {
    admin.initializeApp({
      credential: admin.credential.cert(require(saPath)),
    });
  }

  const db = admin.firestore();
  let released = 0;

  for (const entry of entries) {
    try {
      await db.collection('newsletter-sources').doc(entry.id).update({
        status: 'ready',
        usedBy: null,
        claimedBy: null,
        usedAt: null,
        claimedAt: null,
      });
      released++;
    } catch (e) {
      console.warn(`Failed to release ${entry.id}: ${e.message}`);
    }
  }

  // Clear the tracker
  jetpack.write(claimedFile, []);

  return released;
}

