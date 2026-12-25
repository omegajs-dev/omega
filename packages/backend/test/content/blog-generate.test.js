/**
 * Blog article generation, for a brand that writes a `blog.content`. By default it checks the
 * blog auto-publisher config reads (no AI, no publishing). With `--extended`
 * (`npm test -- --extended test/content/blog-generate.test.js` in packages/backend)
 * it runs the daily cron's pipeline: resolve a source, have Ghostii write the
 * article, which no testing run publishes. That costs AI tokens and needs
 * OMEGA_ADMIN_KEY, OPENAI_API_KEY and, for a $parent source, PARENT_API_URL
 * (or `parent` in config/omega.json5). Extended-only knobs: BLOG_SOURCE=<type>
 * ('$brand', '$parent', '$feed:<url>', a URL or text; default a random source of
 * the first content entry) and BLOG_OPEN=1 (open the output folder, macOS).
 */
const path = require('path');
const { execSync } = require('child_process');
const jetpack = require('fs-jetpack');
const powertools = require('node-powertools');
const { loadHandler } = require('../../dist/omega/libraries/load-handler.js');
const { chosenProvider } = require('../../dist/vendor/config/index.js');
const assert = require('node:assert/strict');
const { test, emulator, SUITE_TIMEOUT } = require('@omega.js/backend/test');

test('Generate a blog article (config check by default, full AI pipeline with TEST_EXTENDED_MODE)', { timeout: SUITE_TIMEOUT }, async (t) => {
  const { omega, ctx, config } = await emulator();
  const env = process.env;
  const blogConfig = omega.config.blog;
  // The pick the auto-publisher makes
  const providerName = chosenProvider(blogConfig?.providers, 'ghostii');

  // Omega fills in no `blog`, so there is only a brand's own to read
  if (!blogConfig?.content) {
    return t.skip('the brand writes no blog.content');
  }

  // --- Default mode: config validation ---
  if (!env.TEST_EXTENDED_MODE) {
    const contentArray = powertools.arrayify(blogConfig.content);
    assert.ok(contentArray.length > 0, 'blog.content has at least one entry');

    const entry = contentArray[0];
    assert.ok(Array.isArray(entry.sources), 'first entry has sources array');
    assert.ok(entry.sources.length > 0, 'first entry has at least one source');

    // Verify source types are valid
    for (const source of entry.sources) {
      const validTypes = source === '$brand'
        || source === '$parent'
        || source.startsWith('$feed:')
        || source.startsWith('http')
        || typeof source === 'string';
      assert.ok(validTypes, `source "${source}" is a valid type`);
    }

    // Verify provider exists
    const providerPath = path.join(__dirname, '..', '..', 'dist', 'omega', 'libraries', 'content', `${providerName}.js`);
    assert.ok(jetpack.exists(providerPath), `provider "${providerName}" exists at ${providerPath}`);

    console.log(`\n[blog-generate] Config OK:`);
    console.log(`  provider: ${providerName}`);
    console.log(`  enabled: ${blogConfig.enabled}`);
    console.log(`  entries: ${contentArray.length}`);
    console.log(`  sources: ${entry.sources.join(', ')}`);
    console.log(`  categories: ${(entry.categories || []).join(', ') || '(none)'}`);
    console.log(`  tone: ${entry.tone || '(default)'}`);
    console.log(`  (Set TEST_EXTENDED_MODE=1 to run the full AI pipeline.)`);
    return;
  }

  // --- Extended mode: full AI pipeline ---
  if (!blogConfig.enabled) {
    return t.skip('blog.enabled is false in config');
  }

  const publisherPath = path.join(__dirname, '..', '..', 'dist', 'omega', 'events', 'cron', 'daily', 'blog-auto-publisher.js');
  const publisher = loadHandler(publisherPath);

  // Get content entries
  const contentArray = powertools.arrayify(blogConfig.content);
  assert.ok(contentArray.length > 0, 'blog.content has at least one entry');

  // Clone and override for test
  const content = JSON.parse(JSON.stringify(contentArray));
  content[0].chance = 1.0;
  content[0].quantity = 1;

  // Override source if env specified
  if (env.BLOG_SOURCE) {
    content[0].sources = [env.BLOG_SOURCE];
  }

  omega.config.blog.content = content;

  // Output dir
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').replace(/-(\d{3})Z$/, '');
  const outDir = path.join(process.cwd(), '..', '.temp', 'blog', `run-${stamp}`);
  jetpack.dir(outDir);

  console.log(`\n[blog-generate] Extended mode: full AI pipeline`);
  console.log(`  provider: ${providerName}`);
  console.log(`  sources: ${content[0].sources.join(', ')}`);
  console.log(`  output: ${outDir}`);

  // Run the publisher
  await publisher({
    omega,
    ctx,
    context: {},
  });

  // Write metadata
  jetpack.write(path.join(outDir, 'metadata.json'), JSON.stringify({
    mode: 'extended',
    provider: providerName,
    sources: content[0].sources,
    timestamp: new Date().toISOString(),
  }, null, 2));

  console.log(`\n[blog-generate] Done. Output: ${outDir}`);

  // Auto-open (macOS)
  if (env.BLOG_OPEN === '1' && process.platform === 'darwin') {
    try { execSync(`open "${outDir}"`); } catch (e) { /* no-op */ }
  }

  assert.ok(true, 'Blog auto-publisher completed');
});
