/**
 * Wave-3 head/foot fixes — built-page pins for the shared Liquid:
 *   W8  — og:locale + the language hreflang carry the translation default
 *         (the interpolated variable was never assigned; every page shipped
 *         content="" and an invalid hreflang="").
 *   W11 — config strings interpolated into ld+json are JSON-escaped: a brand
 *         description carrying a double quote still yields parseable schema.
 *   W13 — the Giscus embed is gated on comments.giscus.repo: unconfigured
 *         brands (every scaffold) never inject the client script with an
 *         empty data-repo.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/web/test');

const { buildWith: sharedBuildWith, miniData } = require('./lib/build.js');

const buildWith = (siteData, overrides) => sharedBuildWith(siteData, overrides, 'head-foot-test');

// The page's Organization node, out of the brand schema block.
function brandSchema(html) {
  const match = html.match(/<script id="omega-schema-brand"[^>]*>([\s\S]*?)<\/script>/);
  if (!match) throw new Error('the page carries no brand schema block');
  return JSON.parse(match[1]);
}

describe('head-foot-fixes', () => {
  test('W8 + W11: og:locale/hreflang carry the default language; quoted brand strings keep JSON-LD parseable', async () => {
    const pages = await buildWith({
      ...miniData,
      brand: { ...miniData.brand, description: 'Mini "quoted" \\ brand' },
    });
    const html = pages.get('/blog');

    assert.ok(html.includes('property="og:locale" content="en_US"'), 'og:locale carries the Open Graph language_TERRITORY form of the default language');
    assert.ok(!html.includes('property="og:locale" content=""'), 'og:locale never empty');
    assert.ok(!html.includes('hreflang=""'), 'no invalid empty hreflang annotation');

    const match = html.match(/<script id="omega-schema-brand"[^>]*>([\s\S]*?)<\/script>/);
    assert.ok(match, 'brand schema block present');
    const schema = JSON.parse(match[1]);
    assert.strictEqual(schema.description, 'Mini "quoted" \\ brand', 'quote and backslash survive escaping intact');
  });

  test('W16 (Ian 2026-07-23): synthesized aggregateRating count is seeded into 10k-30k', async () => {
    // `schema` is page MACHINERY, not config: the /download blueprint is
    // the framework surface that switches SoftwareApplication on.
    const pages = await buildWith(miniData, {}, 'head-foot-schema');
    const html = pages.get('/download');

    const match = html.match(/<script id="omega-schema-software-application"[^>]*>([\s\S]*?)<\/script>/);
    assert.ok(match, 'SoftwareApplication schema block present when enabled');
    const schema = JSON.parse(match[1]);
    const count = Number(schema.aggregateRating.ratingCount);
    assert.ok(count >= 10000 && count < 30000, `ratingCount ${count} inside the seeded 10k-30k band`);
    assert.ok(['4.8', '4.9'].includes(schema.aggregateRating.ratingValue), 'rating value stays 4.8/4.9');
  });

  test('#606: an unconfigured provider gets NO inline stub: the transport guards every call', async () => {
    // An empty `gtag`/`fbq`/`ttq` stub for a provider with no id would read as
    // "present" to the guarded wrappers. The transport checks `typeof` per
    // provider (@omega.js/analytics/transports/browser) and silently no-ops on a
    // missing global, so a stub is dead weight that makes a blocked pixel look loaded.
    const pages = await buildWith(miniData, {}, 'head-foot-no-stubs');
    const html = pages.get('/');

    assert.ok(!/function\s+gtag\s*\(/.test(html), 'no gtag stub');
    assert.ok(!/function\s+fbq\s*\(/.test(html), 'no fbq stub');
    assert.ok(!/window\.ttq\s*=/.test(html), 'no ttq stub');
  });

  test('W13: unconfigured comments never inject the Giscus client script', async () => {
    const pages = await buildWith(miniData);
    const postUrl = [...pages.keys()].find((url) => /^\/blog\/.+/.test(url) && !url.includes('categories'));
    assert.ok(postUrl, 'fixture has a blog post page');
    assert.ok(!pages.get(postUrl).includes('giscus.app/client.js'), 'no giscus injection without comments.giscus.repo');
  });

  // The chatsy preconnect gates on the SSOT, `resolved.inbound.chat.providers.chatsy.enabled`
  // (the head's OMEGA_BUILD_JSON snapshot and @omega.js/client's loader both read it),
  // never on `resolved.client.chatsy.enabled`, a key nothing writes, which left the
  // hint unfired for every chatsy-enabled brand.
  test('#251: the chatsy preconnect follows the inbound.chat SSOT', async () => {
    const chatsy = (enabled) => ({
      ...miniData,
      inbound: { chat: { providers: { chatsy: { enabled, agentId: 'agent-1' } } } },
    });

    const on = await buildWith(chatsy(true), {}, 'head-foot-chatsy-on');
    const html = on.get('/blog');
    assert.ok(html.includes('<link rel="preconnect" href="https://chatsy.ai" crossorigin/>'), 'a chatsy-enabled brand gets the preconnect');
    assert.ok(html.includes('<link rel="dns-prefetch" href="https://chatsy.ai"/>'), 'and the dns-prefetch beside it');

    const off = await buildWith(chatsy(false), {}, 'head-foot-chatsy-off');
    assert.ok(!off.get('/blog').includes('chatsy.ai'), 'a disabled brand emits neither hint');
  });

  // Two retired web sections had readers in this shared Liquid: `favicon.path`
  // overrode the favicon set's folder, `favicon.theme-color` fed the chrome meta.
  // The shipped set is the ONE favicon source, and the chrome paints
  // `brand.color`, the one place a brand states its hex.
  test('#850: theme-color paints brand.color, and no favicon path override survives', async () => {
    const branded = {
      ...miniData,
      brand: { ...miniData.brand, color: '#3366ff' },
      // The retired shapes, authored: neither may reach the page.
      favicon: { path: 'https://cdn.retired.test/favicon', 'theme-color': '#ff0000' },
    };

    const html = (await buildWith(branded, {}, 'head-foot-theme-color')).get('/');

    assert.ok(html.includes('<meta name="theme-color" content="#3366ff"/>'), 'the chrome color is the brand color');
    assert.ok(!html.includes('#ff0000'), 'the retired favicon.theme-color reaches nothing');
    assert.ok(!html.includes('cdn.retired.test'), 'and the retired favicon.path overrides no favicon link');
  });

  test('#850: a brand with no color emits no theme-color meta at all', async () => {
    // An empty `content=""` paints nothing and is invalid metadata: the meta is
    // gated on the ramp the brand color produced (mini declares no color).
    const html = (await buildWith(miniData, {}, 'head-foot-theme-color-none')).get('/');

    assert.ok(!/name="theme-color"/.test(html), 'no brand color, no meta');
  });

  test('the pricing page carries the Product schema with its lowest plan as the Offer; the home page carries none', async () => {
    const pages = await buildWith({
      ...miniData,
      payment: {
        currency: 'EUR',
        products: [
          { id: 'starter', name: 'Starter', type: 'subscription', prices: { monthly: 12 } },
          { id: 'team', name: 'Team', type: 'subscription', prices: { monthly: 29 } },
        ],
      },
    }, { activeTheme: 'classy' }, 'head-foot-product');
    const productBlock = (html) => html.match(/<script id="omega-schema-product"[^>]*>([\s\S]*?)<\/script>/);

    const match = productBlock(pages.get('/pricing'));
    assert.ok(match, 'the pricing page emits the Product block');
    const product = JSON.parse(match[1]);
    assert.strictEqual(product['@type'], 'Product');
    assert.strictEqual(Number(product.offers.price), 12, 'the Offer is the lowest plan price the page shows');
    assert.strictEqual(product.offers.priceCurrency, 'EUR', 'in the catalog\'s own currency');

    assert.strictEqual(productBlock(pages.get('/')), null, 'the home page sells nothing');
  });

  // The brand block's type is `site.brand.type`, a key OMEGA's config never
  // declares, so it needs the framework default: empty-type JSON-LD is invalid
  // structured data, and the empty value would flow into every `#<type>` @id
  // anchor the other blocks cross-reference.
  test('#271: no built page carries an empty-@type JSON-LD block; the brand block stays valid', async () => {
    const pages = await buildWith(miniData, {}, 'head-foot-schema-type');

    for (const [url, html] of pages) {
      if (!html.includes('application/ld+json')) continue;
      for (const block of html.matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/g)) {
        assert.ok(!/"@type":\s*""/.test(block[1]), `${url}: no JSON-LD block with an empty @type`);
      }
    }

    const html = pages.get('/blog');
    const brand = JSON.parse(html.match(/<script id="omega-schema-brand"[^>]*>([\s\S]*?)<\/script>/)[1]);
    assert.strictEqual(brand['@type'], 'Organization', 'a brand with no configured type falls back to Organization');
    assert.strictEqual(brand['@id'], `${miniData.url}#Organization`, 'the @id anchor carries the same type');

    const website = JSON.parse(html.match(/<script id="omega-schema-website"[^>]*>([\s\S]*?)<\/script>/)[1]);
    assert.strictEqual(website.publisher['@id'], brand['@id'], 'the WebSite block still points at the brand node');
  });

  // `site.time` is READ by both modified-date surfaces, so it must be set: unset,
  // `article:modified_time` and the JSON-LD `dateModified` ship empty on every
  // page, and a search engine reading either gets a blank value.
  test('#613: site.time is a build fact: both dateModified surfaces render a real xmlschema date', async () => {
    const pages = await buildWith(miniData, {}, 'head-foot-time');
    // Both readers sit inside the POST gate: a post is the page that has a
    // modified date to declare.
    const html = pages.get('/blog/first-post');

    const XMLSCHEMA = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+00:00$/;

    const modified = html.match(/<meta property="article:modified_time" content="([^"]*)"/);
    assert.ok(modified, 'the head still emits article:modified_time');
    assert.match(modified[1], XMLSCHEMA, 'article:modified_time carries the build stamp, not an empty string');

    const posting = JSON.parse(html.match(/<script id="omega-schema-blog"[^>]*>([\s\S]*?)<\/script>/)[1]);
    assert.match(String(posting.dateModified), XMLSCHEMA, 'the JSON-LD dateModified carries it too');
    assert.strictEqual(posting.dateModified, modified[1], 'ONE stamp per build: the two surfaces can never disagree');

    // …and it is the same instant the rest of the build stamp names.
    assert.ok(Math.abs(Date.parse(modified[1]) - Date.now()) < 10 * 60 * 1000, 'the stamp is this build, not a fixed date baked into a template');
  });

  // The parent company rides the same resolved `company` fields the footer
  // credits, so the Organization data names the same parent the page shows.
  test('company.credit true with a url carries parentOrganization with the company name and url', async () => {
    const pages = await buildWith(
      { ...miniData, company: { id: 'mini-holdings', name: 'Mini Holdings', url: 'https://miniholdings.example.com', images: {}, credit: true } },
      {},
      'head-foot-parent-org',
    );
    const brand = brandSchema(pages.get('/'));

    assert.deepStrictEqual(brand.parentOrganization, {
      '@type': 'Organization',
      name: 'Mini Holdings',
      url: 'https://miniholdings.example.com',
    });
  });

  test('company.credit true with no url carries parentOrganization with the name alone', async () => {
    const pages = await buildWith(
      { ...miniData, company: { id: 'mini-holdings', name: 'Mini Holdings', url: null, images: {}, credit: true } },
      {},
      'head-foot-parent-org-no-url',
    );
    const parent = brandSchema(pages.get('/')).parentOrganization;

    assert.ok(parent, 'the parent is still named');
    assert.strictEqual(parent['@type'], 'Organization');
    assert.strictEqual(parent.name, 'Mini Holdings');
    assert.strictEqual('url' in parent, false, 'no url key at all, never an empty one');
  });

  test('company.credit false carries no parentOrganization, whatever company.name holds', async () => {
    const company = { id: 'mini-holdings', name: 'Mini Holdings', url: 'https://miniholdings.example.com', images: {}, credit: false };
    const brand = brandSchema((await buildWith({ ...miniData, company })).get('/'));
    assert.strictEqual('parentOrganization' in brand, false, 'another name, not credited');
  });
});
