/**
 * Newsflash section-library lane: builds
 * the mini fixture with the newsflash theme active and pins the skin+forks
 * model: the identity forks (rundown/desks sections, the rule-head +
 * lede + story-card + byline components, the newsletter-cta fork with its
 * rail variant) wear newsflash-* BEM classes, while the commodity surfaces
 * (marketing/stats, marketing/cta, the taxonomy/about/team/pricing layouts)
 * fall through to BASE markup (omega-* classes) restyled by scss alone.
 */
const path = require('node:path');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { describe, test, writeTree } = require('@omega.js/web/test');

const { collectSectionAssets } = require('../../dist/sections.js');
const { buildSite, buildWith: sharedBuildWith, miniData, BARE } = require('../lib/build.js');
const { assertEmailNamedByAria } = require('../lib/email-field.js');
const { THEMES_DIR, BASE_THEME } = require('../lib/web-target.js');

const nfData = { ...miniData, theme: { id: 'newsflash' } };
const buildWith = (siteData, overrides) => sharedBuildWith(siteData, overrides, 'sections-nf-test');

const bareNfData = { ...JSON.parse(fs.readFileSync(path.join(BARE, 'site-data.json'), 'utf8')), theme: { id: 'newsflash' } };
const HOME_PAGE = ['---', 'layout: blueprint/index', 'permalink: /', '---', ''].join('\n');
const TECH_POST = [
  '---',
  'layout: blueprint/blog/post',
  'post:',
  '  title: "Chip news"',
  '  description: "A tech story"',
  '  author: jane doe',
  '  id: 2000001',
  '  categories: ["Tech"]',
  '---',
  '',
  'Alpha bravo charlie delta echo foxtrot.',
  '',
].join('\n');

/** A production build of a consumer whose home rides the newsflash index layout. */
const buildHome = (files, name) => buildSite(writeTree({ 'pages/index.md': HOME_PAGE, ...files }, `omega-${name}-`), bareNfData, { environment: 'production' }, name);

/** Every value of one attribute, quoted or bare (a production build minifies). */
function attrValues(html, name) {
  return [...html.matchAll(new RegExp(`\\s${name}=(?:"([^"]*)"|([^\\s>]+))`, 'g'))].map((match) => match[1] ?? match[2]);
}

/** Each category page the html links to that the build did not make. */
function deadCategoryLinks(pages, html) {
  return attrValues(html, 'href')
    .map((href) => href.replace(/^https?:\/\/[^/]+/, ''))
    .filter((url) => url.startsWith('/blog/categories/') && !pages.has(url));
}

/** Each `#id` the html links to that names no id on the page. */
function deadFragments(html) {
  const ids = attrValues(html, 'id');

  return attrValues(html, 'href')
    .filter((href) => href.length > 1 && href.startsWith('#'))
    .filter((href) => !ids.includes(href.slice(1)));
}

describe('sections-newsflash', () => {
  test('newsflash index bands: kept forks in nf vocabulary, stats falls through to base', async () => {
    const pages = await buildWith(nfData);
    const home = pages.get('/about'); // the fixture page that rides the index layout

    // marketing/stats fork is DELETED: the BASE band serves, and the
    // data-omega-countup contract newsflash had dropped returns with it.
    assert.ok(home.includes('omega-stats'), 'base stats markup serves the shared id');
    assert.ok(home.includes('data-omega-countup'), 'the count-up contract returns');
    assert.ok(home.includes('2M+'), 'items bridged from resolved.stats');
    assert.ok(!home.includes('stat-num'), 'no trace of the deleted fork vocabulary');

    // marketing/rundown (kept fork): rule head + lede + numbered feed, BEM
    assert.ok(home.includes('Original reporting'), 'rundown items over the data bridge');
    assert.ok(home.includes('newsflash-feed__num'), 'numbered feed cluster');
    assert.ok(home.includes('newsflash-accent">morning'), 'lede accent span');

    // marketing/desks (kept fork): the theme's desks (Tech, Culture, Money)
    // have no category page on this fixture (Growth, Marketing), so the band drops.
    assert.ok(!home.includes('newsflash-desks__icon'), 'no desk card without a category page');
    assert.ok(!home.includes('Three desks, one standard'), 'and no desks band: its head drops with the cards');
    assert.deepEqual(deadCategoryLinks(pages, home), [], 'no desk links a category page the build never made');
  });

  test('news/story-card + news/byline: the posts-driven tile family (component-in-component)', async () => {
    const pages = await buildWith(nfData);

    // Blog index grid: tiles render through the component (byline nested inside)
    const blog = pages.get('/blog');
    assert.ok(blog.includes('newsflash-story-card'), 'tile markup present (BEM)');
    assert.ok(blog.includes('newsflash-byline'), 'byline block class through the nested component');
    assert.ok(blog.includes('Mini story 17'), 'enriched posts in the grid');
    assert.ok(blog.includes('Dec 15, 2023'), 'pre-formatted date arg');
    assert.ok(blog.includes('min read'), 'captured readtime through the byline');
    assert.ok(!blog.includes('>Undefined<'), 'kicker default-guard: no "Undefined" from title-casing a missing category');

    // Category pages fall through to the BASE taxonomy layout:
    // base post-cards, no newsflash fork vocabulary.
    const growth = pages.get('/blog/categories/growth');
    assert.ok(growth.includes('omega-post-card'), 'base post-card include serves the category grid');
    assert.ok(!growth.includes('newsflash-story-card'), 'no fork tile on the fallthrough page');

    // Index bands: top stories + more-to-chew-on tiles via the same component
    const home = pages.get('/about'); // rides the index layout
    assert.ok(home.includes('Mini story 16'), 'top-stories tile (slot 3)');
    assert.ok(home.includes('Mini story 03'), 'more-to-chew-on tile (slot 17)');
  });

  test('rule-head/lede on the kept forks; about and team fall through to base', async () => {
    const pages = await buildWith(nfData);

    // The link slot renders live: index top-stories and blog/post related both
    // pass link args through the rule-head component (BEM classes).
    const home = pages.get('/about'); // rides the index layout
    assert.ok(/Top stories<\/h2>[\s\S]{0,200}View all/.test(home), 'top-stories head links View all through the component');
    assert.ok(home.includes('newsflash-rule-head__rule'), 'rule element wears the BEM class');
    const post = pages.get('/blog/first-post');
    assert.ok(post.includes('View all'), 'related-posts head link');
    assert.ok(post.includes('newsflash-rule-head'), 'post band heads render through the component');

    // The lede component serves the kept index bands (accent span, BEM)
    assert.ok(home.includes('newsflash-lede'), 'lede block class on the kept bands');

    // about and team/member forks are DELETED: the base compositions serve,
    // with no newsflash fork vocabulary anywhere on them. (/about in the mini
    // fixture rides blueprint/index; /about-blueprint is the real about page.)
    const about = pages.get('/about-blueprint');
    assert.ok(about.includes('omega-display'), 'about renders the base masthead cluster');
    assert.ok(!about.includes('newsflash-rule-head'), 'no fork heads on the fallthrough page');
    const member = pages.get('/team/avery-quinn');
    assert.ok(member.includes('omega-person'), 'member renders the base portrait split');
    assert.ok(!member.includes('newsflash-rule-head'), 'no fork heads on the fallthrough page');
  });

  test('the newsletter slab renders through the nf override on posts and the blog index, as a managed form on both', async () => {
    const pages = await buildWith(nfData);

    // Post pages: a plain action="/email-subscription" form would post to a page
    // that doesn't exist, so the managed form-manager dialect rides instead,
    // inside the narrow centered column.
    const post = pages.get('/blog/first-post');
    assert.ok(!post.includes('email-subscription'), 'the dead action-form dialect died');
    assert.ok(post.includes('data-omega-section="marketing/newsletter-cta"'), 'presence-init root reaches nf posts');
    assert.ok(post.includes('data-form-state="initializing"'), 'posts speak the form-manager dialect');
    assert.ok(!post.includes('newsletter-success-alert') && !post.includes('newsletter-error-alert'), 'the static alert slots are culled: FormManager presents success/error as toasts, the baked divs were never toggled');
    assert.ok(post.includes('<div class="row justify-content-center"><div class="col-xl-8 col-lg-8 col-md-12 col-12">'), 'narrow knob wraps the card in the centered column');

    // Blog index: the inline slab had the managed markup but NO presence-init
    // root, so nothing ever bound it (frozen at "initializing", no-op submit).
    // Composing the section is what turns the binding on.
    const blog = pages.get('/blog');
    assert.ok(blog.includes('data-omega-section="marketing/newsletter-cta"'), 'the index slab carries the root the section js binds to');
    assert.ok(blog.includes('Never miss a'), 'index copy rode the bridge');
    assert.ok(!blog.includes('<div class="row justify-content-center"><div class="col-xl-8'), 'index stays full-width (narrow off)');
  });

  test('asset inherit over the real tree: the nf override keeps the base FormManager js in the bundle', () => {
    const entries = collectSectionAssets([path.join(THEMES_DIR, 'newsflash'), BASE_THEME]);
    const entry = entries.find((item) => item.kind === 'section' && item.id === 'marketing/newsletter-cta');
    assert.ok(entry, 'entry collected');
    assert.ok(entry.js && entry.js.includes(`${path.sep}base${path.sep}`), `js inherited from the base layer, got: ${entry.js}`);
    assert.strictEqual(entry.scss, null, 'no scss on either layer: nothing invented');
  });

  test('newsflash has no cta fork: marketing/cta falls through to base everywhere', async () => {
    const pages = await buildWith(nfData);

    // /download (a fallthrough layout) gets the BASE cta band too; scss restyles
    // omega-cta as the dark big-read slab. Base markup ignores icon keys.
    const download = pages.get('/download');
    assert.ok(download.includes('omega-cta'), 'base cta markup serves the shared id');
    assert.ok(!download.includes('cta-panel'), 'no trace of the deleted fork vocabulary');
  });

  test('a body-called hero deliberately falls through to base', async () => {
    const pages = await buildWith(nfData);

    // nf composes no hero in its own vocabulary (the lede/splash family serves
    // that role), so {% section "marketing/hero" %} resolves consumer → nf →
    // base and the base serves. Fork only what the theme's design vocabulary
    // actually has.
    const demo = pages.get('/sections-demo');
    assert.ok(demo.includes('omega-hero'), 'body-called hero falls through to the base');
    assert.ok(!demo.includes('newsflash-hero'), 'nf hero vocabulary absent: no nf hero section exists');
  });

  test('the rail signup card: the kept newsletter-cta fork\'s rail variant', async () => {
    const pages = await buildWith(nfData);
    const home = pages.get('/about'); // the fixture page that rides the index layout

    // An inline card posting to action="/email-subscription" would hit a page
    // that doesn't exist. The rail variant of the nf newsletter-cta override rides
    // instead: managed dialect, js bound through its own root, no section/
    // container wrapper (it composes inside the aside rail).
    assert.ok(!home.includes('email-subscription'), 'the dead action-form dialect died on the index rail');
    assert.ok(home.includes('data-omega-section="marketing/newsletter-cta"'), 'the rail card is an instance of the shared section, with the root its js binds to');
    assert.ok(home.includes('data-form-state="initializing"'), 'rail speaks the form-manager dialect');
    assert.ok(home.includes('button-text'), 'button text swaps through the managed span');
    assert.equal(home.match(/id="signup"/g).length, 1, 'the rail alone carries the hero deep link: no second signup band');
    assert.ok(home.includes('Free forever. Unsubscribe anytime.'), 'disclaimer rides the bridge');

    // The index cta band composes the same BASE section the fallthrough pages
    // get (the fork is deleted; scss owns the big-read look).
    assert.ok(home.includes('omega-cta'), 'base cta band through the section');
    assert.ok(home.includes('omega-ink-panel'), 'the band rides the ink panel scss restyles');
  });

  test('the rail\'s email input is named by its aria-label, with no label pointing at it', async () => {
    const pages = await buildWith(nfData);

    assertEmailNamedByAria(pages.get('/about'), '#signup form'); // the fixture page that rides the index layout
  });

  test('a home with no posts: no desks band, and a signup band under the #signup buttons', async () => {
    const pages = await buildHome({}, 'nf-home-no-posts');
    const home = pages.get('/');

    assert.ok(!home.includes('newsflash-desks__icon'), 'no desk card without a category page');
    assert.ok(!home.includes('Three desks, one standard'), 'and no desks band: its head drops with the cards');
    assert.deepEqual(deadCategoryLinks(pages, home), [], 'no desk links a category page the build never made');
    assert.equal(attrValues(home, 'href').filter((href) => href === '#signup').length, 2, 'both "Get the newsletter" buttons stay');
    assert.match(home, /<section(?=[^>]*\sid="?signup[\s">])[^>]*\sdata-omega-section="?marketing\/newsletter-cta[\s">]/, 'the slab band carries the anchor the rail would');
    assert.deepEqual(deadFragments(home), [], 'every fragment lands on an id');
  });

  test('a desk renders only when its category page exists', async () => {
    const pages = await buildHome({ '_posts/2024-01-15-chip-news.md': TECH_POST }, 'nf-home-tech');
    const home = pages.get('/');

    assert.ok(pages.has('/blog/categories/tech'), 'the build makes the Tech category page');
    assert.ok(attrValues(home, 'href').includes('/blog/categories/tech'), 'the Tech desk links its page');
    assert.ok(home.includes('newsflash-desks__icon'), 'desk icon chip wears the BEM class');
    assert.ok(home.includes('Three desks, one standard'), 'the band keeps its head while one desk is live');
    assert.equal(home.match(/Read the desk/g).length, 1, 'the one live desk, alone');
    assert.deepEqual(deadCategoryLinks(pages, home), [], 'Culture and Money drop: no page, no card');
  });

  test('a desk href with a trailing slash, a query or a hash still finds its category page', async () => {
    const hrefs = ['/blog/categories/tech/', '/blog/categories/tech?ref=home', '/blog/categories/tech#latest'];
    const desks = { items: hrefs.map((href, at) => ({ title: `Desk ${at}`, description: 'Chips.', icon: 'fa-solid fa-microchip', href })) };
    const pages = await buildHome({ '_posts/2024-01-15-chip-news.md': TECH_POST, 'pages/index.11tydata.json': JSON.stringify({ desks }) }, 'nf-home-desk-hrefs');
    const home = pages.get('/');

    assert.ok(pages.has('/blog/categories/tech'), 'the build makes the Tech category page');
    assert.equal((home.match(/Read the desk/g) || []).length, 3, 'every desk naming that page stays');
    for (const href of hrefs) assert.ok(attrValues(home, 'href').includes(href), `the desk links ${href} as written`);
  });

  test('no newsletter configured: the #signup buttons go with it', async () => {
    const pages = await buildHome({ 'pages/index.11tydata.json': JSON.stringify({ newsletter: null }) }, 'nf-home-no-newsletter');
    const home = pages.get('/');

    assert.ok(!attrValues(home, 'id').includes('signup'), 'no signup band to land on');
    assert.ok(!attrValues(home, 'href').includes('#signup'), 'so neither button links one');
    assert.ok(home.includes('Read the latest'), 'the hero keeps its primary button');
    assert.deepEqual(deadFragments(home), [], 'every fragment lands on an id');
  });
});
