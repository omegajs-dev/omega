/**
 * marketing/hero contract pins: the REAL base section through the real
 * engine. A demo that IS the hero visual (a side demo of any type, a video demo
 * in any placement) suppresses the product frame.
 *
 * The build-level pins read the SHOWCASE gallery's per-variant frame pages: the
 * `demo:` roster in the hero's own json5 is the authored composition, and each
 * variant renders on its own /test/sections/…/frames/ page.
 */
const assert = require('node:assert/strict');
const { describe, test, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const cheerio = require('cheerio');
const { Liquid } = require('liquidjs');

const { registerSectionTags } = require('../../../dist/sections.js');
const { registerLiquid } = require('../../../dist/vendor/template-kit/register-liquid.js');
const { buildWith: sharedBuildWith, miniData } = require('../../lib/build.js');
const { runningPage, sitePage } = require('../../lib/running-page.js');
const { BASE_THEME } = require('../../lib/web-target.js');

const buildWith = (siteData, overrides) => sharedBuildWith(siteData, overrides, 'sections-hero-test');

const SITE = { site: { brand: { name: 'ACME' } } };

/**
 * Fresh engine over the REAL base theme layer with a captured warn sink —
 * the shipped section.json5 IS the schema under test, so no fixture stands in.
 * Icons are native markup — the section emits `<i class="fa-solid
 * fa-<name>">` and the build's inlining pass fills it later, so the class is
 * what the assertions read.
 */
function makeEngine() {
  const warnings = [];
  const engine = new Liquid();
  registerSectionTags(engine, { baseDirs: [BASE_THEME], warn: (message) => warnings.push(message) });
  registerLiquid(engine, {
    site: SITE.site,
    getCollection: () => [],
    getCollectionNames: () => [],
    fileExists: () => false,
    markdown: (content) => content,
    icons: { fontAwesomeDirs: [], aliasFile: null, flagsDir: null, style: 'solid' },
    logos: { dir: '' },
  });
  return { engine, warnings };
}

// ─── Button icon + class ─────────────────────────────────────────────────────

/** The one hero CTA anchor (open tag through close) carrying `text`. */
function ctaFor(html, text) {
  const anchors = html.match(/<a [^>]*class="btn [^"]*"[^>]*>[\s\S]*?<\/a>/g) || [];
  return anchors.find((anchor) => anchor.includes(text)) || null;
}

// ─── The video demo type ─────────────────────────────────────────────────────

/** The one `<video>` open tag (attributes included) in a render. */
function videoTag(html) {
  const match = html.match(/<video[^>]*>/);
  return match ? match[0] : null;
}

// ─── The breadcrumb trail ────────────────────────────────────────────────────

/** The one breadcrumb nav (open tag through close) in a render. */
function breadcrumbNav(html) {
  const match = html.match(/<nav [^>]*aria-label="Breadcrumb"[^>]*>[\s\S]*?<\/nav>/);
  return match ? match[0] : null;
}

// ─── The example form's fields ───────────────────────────────────────────────

/** What each field of a hero's example form asks a browser for, by its name: `autocomplete`. */
async function wordsOf(type, options) {
  const { engine } = makeEngine();
  const demo = JSON.stringify({ enabled: true, type, options });
  const $ = cheerio.load(await engine.parseAndRender(`{% section "marketing/hero" %}\ndemo: ${demo}\n{% endsection %}`, SITE));
  const fields = $('#hero-demo-form').find('input, select, textarea').toArray();

  return Object.fromEntries(fields.map((field) => [field.attribs.name, field.attribs.autocomplete]));
}

// ─── The example form, sent ──────────────────────────────────────────────────

/**
 * Send the example form of a hero on a page of this theme, as a visitor does, and answer where the page went.
 * A form that asks before its own leave ("Leave site?") goes nowhere here: `casePage` answers "Stay".
 * @param {object} t - The case's context.
 * @param {string} theme
 * @param {string} redirect - The form's own address.
 * @returns {Promise<{path: string, query: object}>}
 */
async function sentTo(t, theme, redirect) {
  const { engine } = makeEngine();
  const body = await engine.parseAndRender(`{% section "marketing/hero" %}
demo:
  enabled: true
  type: form
  options:
    redirect: "${redirect}"
    fields:
      - name: email
        type: email
      - name: company
        type: text
    button:
      text: Get a quote
{% endsection %}`, SITE);
  const { page, requests } = await runningPage({ body, theme, routes: { '/contact': { body: '' }, '/dashboard/account': { body: '' } } });
  await page.waitForSelector('#hero-demo-form[data-form-state="ready"]', { timeout: SPAWN_TIMEOUT });

  await page.type('#hero-demo-form [name="email"]', 'ada@brand.test');
  await page.keyboard.press('Enter');

  const landings = () => [...requests('/contact'), ...requests('/dashboard/account')];
  await t.waitFor(() => assert.strictEqual(landings().length, 1), { timeout: SPAWN_TIMEOUT });
  const [{ path: address, query }] = landings();
  return { path: address, query };
}

describe('sections-hero', () => {
  for (const theme of ['classy', 'newsflash', 'neobrutalism']) {
    test(`the example form goes to its address with the fields that were filled in, in ${theme}`, async (t) => {
      assert.deepStrictEqual(await sentTo(t, theme, '/contact'), { path: '/contact', query: { email: 'ada@brand.test' } });
    });
  }

  test('a brand\'s own example form takes its checkboxes along: only the ticked ones, which are ticked again on the next page', async (t) => {
    const { engine } = makeEngine();
    const body = await engine.parseAndRender(`{% section "marketing/hero" %}
demo:
  enabled: true
  type: custom
  options:
    content: >-
      <form id="hero-demo-form" data-redirect="/start" data-form-state="initializing">
      <input type="checkbox" name="terms">
      <input type="checkbox" name="news">
      <input type="checkbox" name="topic" value="design">
      <input type="checkbox" name="topic" value="print">
      <input type="checkbox" name="topic" value="web">
      <button type="submit">Go on</button>
      </form>
{% endsection %}`, SITE);
    // The next page has the same form, which fills from its address
    const { page, requests } = await runningPage({ body, routes: { '/start': { body: (await sitePage({ address: '/start', body })).html } } });
    const wait = { timeout: SPAWN_TIMEOUT };
    const READY = '#hero-demo-form[data-form-state="ready"]';
    await page.waitForSelector(READY, wait);

    for (const box of ['[name="news"]', '[value="design"]', '[value="web"]']) await page.$eval(`#hero-demo-form ${box}`, ($box) => $box.click());
    await page.$eval('#hero-demo-form button', ($button) => $button.click());

    await t.waitFor(() => assert.strictEqual(requests('/start').length, 1), wait);
    assert.strictEqual('terms' in requests('/start')[0].query, false);
    await t.waitFor(() => assert.strictEqual(new URL(page.url()).pathname, '/start'), wait);
    await page.waitForSelector(READY, wait);
    assert.deepStrictEqual(await page.$$eval('#hero-demo-form input', ($boxes) => $boxes.filter(({ checked }) => checked).map(({ name, value }) => `${name}=${value}`)), ['news=on', 'topic=design', 'topic=web']);
  });

  test('an example form whose address is a script goes to the account page', async (t) => {
    assert.deepStrictEqual(await sentTo(t, 'classy', 'javascript:alert(1)'), { path: '/dashboard/account', query: { email: 'ada@brand.test' } });
  });

  // ─── One enabled contract for both CTA buttons ───────────────────────────────
  test('primary_button.enabled false hides it; absent enabled keeps it visible', async () => {
    const { engine, warnings } = makeEngine();
    const hidden = await engine.parseAndRender(
      '{% section "marketing/hero" %}\nprimary_button:\n  enabled: false\n  text: "Start writing free"\n{% endsection %}',
      SITE,
    );
    assert.ok(!hidden.includes('Start writing free'), 'enabled: false suppresses the primary CTA');

    const shown = await engine.parseAndRender(
      '{% section "marketing/hero" %}\nprimary_button:\n  text: "Start writing free"\n{% endsection %}',
      SITE,
    );
    assert.ok(shown.includes('Start writing free'), 'absent enabled keeps the primary CTA (default-visible)');
    assert.deepStrictEqual(warnings, []);
  });

  // ─── Ported stat cards ───────────────────────────────────────────────────────
  test('hero cards render (count + content) and warn-free: ported stat cards survive', async () => {
    const { engine, warnings } = makeEngine();
    const html = await engine.parseAndRender(
      '{% section "marketing/hero" %}\ncards:\n'
      + '  - number: "99%"\n    label: Undetectable\n    icon: fa-solid fa-shield-check\n'
      + '  - number: "500K+"\n    label: Pieces created\n    icon: fa-solid fa-file-lines\n'
      + '  - number: "30+"\n    label: Languages\n'
      + '{% endsection %}',
      SITE,
    );
    assert.strictEqual((html.match(/class="omega-hero__card"/g) || []).length, 3, 'one card per item');
    assert.ok(html.includes('99%') && html.includes('Undetectable'), 'number + label render');
    assert.ok(html.includes('500K+') && html.includes('Pieces created'), 'every item renders, not just the first');
    assert.ok(html.includes('30+') && html.includes('Languages'), 'an icon-less card renders too');
    assert.ok(html.includes('fa-shield-check'), 'optional icon rides the one fa-* mechanism');
    assert.deepStrictEqual(warnings, [], 'cards is a declared arg: no unknown-arg warning');

    const without = await engine.parseAndRender('{% section "marketing/hero" %}', SITE);
    assert.ok(!without.includes('omega-hero__card'), 'no cards arg renders no card row (brand content, never a theme default)');
  });

  // ─── The form demo type ──────────────────────────────────────────────────────
  test('demo type "form" renders the field cluster on the shipped showcase frame', async () => {
    const pages = await buildWith(miniData);
    const page = pages.get('/test/sections/marketing/hero/frames/form');
    assert.ok(page, 'the Form variant frame built');

    assert.ok(page.includes('Select industry'), 'select placeholder renders (the issue grep, now positive)');
    assert.ok(page.includes('<select') && page.includes('name="industry"'), 'select field rendered');
    assert.ok(page.includes('<textarea') && page.includes('name="message"'), 'textarea field rendered');
    assert.ok(page.includes('id="hero-demo-form"') && page.includes('data-form-state="initializing"'), 'the FormManager contract markup rides the form lane');
    assert.ok(page.includes('data-redirect="/contact"'), 'the configurable action rides through');
    assert.ok(page.includes('We respond within 24 hours'), 'subtext still renders under the typed lane');

    // Accessibility: every control labeled, the submit button named.
    assert.ok(page.includes('for="hero-demo-industry"') && page.includes('id="hero-demo-industry"'), 'select is labelled by a for/id pair');
    assert.ok(page.includes('for="hero-demo-message"') && page.includes('id="hero-demo-message"'), 'textarea is labelled by a for/id pair');
    assert.ok(/<button type="submit"[^>]*>[\s\S]*?Get quote/.test(page), 'submit button carries its accessible name');
  });

  // ─── What the example form's fields ask for ──────────────────────────────────
  test('the brand names what each field asks for, in the one-field demo and in the form', async () => {
    assert.deepStrictEqual(await wordsOf('input', { name: 'company', input_type: 'text', autocomplete: 'organization' }), { company: 'organization' });
    assert.deepStrictEqual(await wordsOf('form', {
      fields: [
        { name: 'company', type: 'text', autocomplete: 'organization' },
        { name: 'account', type: 'email', autocomplete: 'username' },
        { name: 'where', type: 'select', autocomplete: 'country' },
        { name: 'street', type: 'textarea', autocomplete: 'street-address' },
      ],
    }), { company: 'organization', account: 'username', where: 'country', street: 'street-address' });
  });

  test('where the brand names nothing, an email, a phone and a link say their type, and any other field says off', async () => {
    for (const [type, word] of [['email', 'email'], ['tel', 'tel'], ['url', 'url'], ['text', 'off']]) {
      assert.deepStrictEqual(await wordsOf('input', { name: 'answer', input_type: type }), { answer: word });
    }
    assert.deepStrictEqual(await wordsOf('form', {
      fields: [
        { name: 'mail', type: 'email' },
        { name: 'phone', type: 'tel' },
        { name: 'site', type: 'url' },
        { name: 'company', type: 'text' },
        { name: 'city' },
        { name: 'industry', type: 'select' },
        { name: 'message', type: 'textarea' },
      ],
    }), { mail: 'email', phone: 'tel', site: 'url', company: 'off', city: 'off', industry: 'off', message: 'off' });
  });

  // ─── demo.placement ──────────────────────────────────────────────────────────
  test('demo.placement side sets the demo BESIDE the copy', async () => {
    const { engine, warnings } = makeEngine();
    const html = await engine.parseAndRender(
      '{% section "marketing/hero" %}\ndemo:\n  enabled: true\n  placement: side\n  options:\n'
      + '    placeholder: "Your work email"\n    button:\n      text: "Start free"\n'
      + '{% endsection %}',
      SITE,
    );

    assert.ok(html.includes('omega-hero--side'), 'the band carries the side modifier');
    assert.ok(html.includes('class="omega-hero__split"'), 'copy and demo share a split');
    assert.ok(html.includes('class="omega-hero__copy"'), 'the copy owns its column');

    const copyAt = html.indexOf('class="omega-hero__copy"');
    const demoAt = html.indexOf('class="omega-hero__demo"');
    assert.ok(copyAt > -1 && demoAt > copyAt, 'the copy column opens first, the demo column beside it');

    const copyColumn = html.slice(copyAt, demoAt);
    assert.ok(copyColumn.includes('omega-hero__ctas'), 'the CTAs stay with the copy');
    assert.ok(!copyColumn.includes('id="hero-demo-form"'), 'the demo is NOT under them');
    assert.ok(html.slice(demoAt).includes('id="hero-demo-form"'), 'the demo module renders in the demo column');
    assert.ok(html.includes('Your work email'), 'with the authored options');
    assert.ok(!html.includes('<div class="mt-4"'), 'and never also in the centred slot');
    assert.deepStrictEqual(warnings, [], 'placement rides the declared demo object: no unknown-arg warning');
  });

  test('the default placement keeps the demo centred under the CTAs', async () => {
    const { engine, warnings } = makeEngine();
    const html = await engine.parseAndRender(
      '{% section "marketing/hero" %}\ndemo:\n  enabled: true\n  options:\n    placeholder: "Your work email"\n{% endsection %}',
      SITE,
    );

    assert.ok(!html.includes('omega-hero--side'), 'no modifier without the arg');
    assert.ok(!html.includes('omega-hero__split'), 'no split column');
    assert.ok(html.includes('<div class="mt-4"'), 'the centred demo slot is untouched');
    assert.ok(html.includes('id="hero-demo-form"'), 'and the demo still renders');
    assert.deepStrictEqual(warnings, []);

    // side placement with no demo to place is not a layout: the copy stays whole.
    const empty = await engine.parseAndRender(
      '{% section "marketing/hero" %}\ndemo:\n  placement: side\n{% endsection %}',
      SITE,
    );
    assert.ok(!empty.includes('omega-hero__split'), 'a disabled demo never splits the hero');
  });

  test('an authored class replaces the default and an authored icon renders', async () => {
    const { engine, warnings } = makeEngine();
    const html = await engine.parseAndRender(
      '{% section "marketing/hero" %}\n'
      + 'primary_button:\n  text: "Get started free"\n  href: /dashboard\n  icon: fa-solid fa-rocket\n  class: btn-light\n'
      + 'secondary_button:\n  enabled: true\n  text: "Explore solutions"\n  href: /pricing\n  icon: fa-solid fa-book-open\n  class: btn-outline-light\n'
      + '{% endsection %}',
      SITE,
    );

    const primary = ctaFor(html, 'Get started free');
    assert.ok(primary, 'the primary CTA rendered');
    assert.ok(primary.includes('class="btn btn-light btn-lg"'), `the authored class replaces btn-adaptive: ${primary}`);
    assert.ok(!primary.includes('btn-adaptive'), 'the hardcoded default is gone, not appended to');
    assert.ok(primary.includes('fa-rocket'), 'the icon rides the one native-markup mechanism');
    assert.ok(!primary.includes('omega-nudge'), 'an authored icon takes the arrow nudge\'s place: one glyph per button');

    const secondary = ctaFor(html, 'Explore solutions');
    assert.ok(secondary, 'the secondary CTA rendered');
    assert.ok(secondary.includes('class="btn btn-outline-light btn-lg"'), `same contract on the outline button: ${secondary}`);
    assert.ok(!secondary.includes('btn-outline-adaptive'), 'its default is replaced too');
    assert.ok(secondary.includes('fa-book-open'), 'its icon renders');
    assert.deepStrictEqual(warnings, [], 'icon/class ride the declared button objects: no unknown-arg warning');
  });

  test('no icon, no class: the default render, arrow nudge included', async () => {
    const { engine } = makeEngine();
    const html = await engine.parseAndRender(
      '{% section "marketing/hero" %}\n'
      + 'primary_button:\n  text: "Get started free"\n  href: /signup\n'
      + 'secondary_button:\n  enabled: true\n  text: "See pricing"\n  href: /pricing\n'
      + '{% endsection %}',
      SITE,
    );

    const primary = ctaFor(html, 'Get started free');
    assert.ok(primary.includes('class="btn btn-adaptive btn-lg omega-hover-nudge"'), `the shipped default class: ${primary}`);
    assert.ok(primary.includes('<span class="omega-nudge ms-2">'), 'the nudge span survives');
    assert.ok(primary.includes('fa-arrow-right'), 'with its arrow');

    const secondary = ctaFor(html, 'See pricing');
    assert.ok(secondary.includes('class="btn btn-outline-adaptive btn-lg omega-hover-nudge"'), `the outline default: ${secondary}`);
    assert.ok(secondary.includes('<span class="omega-nudge ms-2">'), 'and its nudge');
  });

  // ─── the headline's second line: authored accent over the default rotator ────
  test('hero: an authored headline_accent wins over the default rotating words', async () => {
    const { engine, warnings } = makeEngine();
    const accented = await engine.parseAndRender(
      '{% section "marketing/hero" %}\nheadline: "Ship your"\nheadline_accent: "next idea"\n{% endsection %}',
      SITE,
    );
    assert.ok(accented.includes('<em>next idea</em>'), `the authored accent renders: ${accented.slice(accented.indexOf('<h1'), accented.indexOf('</h1>'))}`);
    assert.ok(!accented.includes('omega-hero__rotator'), 'the theme\'s default rotator steps aside for it');
    assert.deepStrictEqual(warnings, []);

    const untouched = await engine.parseAndRender('{% section "marketing/hero" %}', SITE);
    assert.ok(untouched.includes('omega-hero__rotator'), 'the default render is still the rotator');
    assert.ok(untouched.includes('<span>modern business</span>'), 'with its shipped words');

    const neither = await engine.parseAndRender(
      '{% section "marketing/hero" %}\nheadline: "Ship your idea"\nrotating: []\n{% endsection %}',
      SITE,
    );
    assert.ok(!neither.includes('omega-hero__rotator'), 'an emptied rotator with no accent renders neither');
    assert.ok(!neither.includes('<em></em>'), 'and no empty accent in its place');
  });

  test('demo type "video" renders the lazy player under the CTAs', async () => {
    const { engine, warnings } = makeEngine();
    const html = await engine.parseAndRender(
      '{% section "marketing/hero" %}\ndemo:\n  enabled: true\n  type: video\n  options:\n'
      + '    class: mw-lg\n    src: "https://cdn.example.com/demo.webm"\n'
      + '    autoplay: true\n    loop: true\n    muted: true\n    controls: false\n'
      + '    subtext: "No sound, autoplay on"\n{% endsection %}',
      SITE,
    );

    const video = videoTag(html);
    assert.ok(video, `the video lane renders a player: ${html.slice(0, 400)}`);
    assert.ok(html.includes('data-lazy="@src https://cdn.example.com/demo.webm"'), 'the source rides the one lazy-media idiom (omega_video), never a bare src');
    assert.ok(html.includes('type="video/webm"'), 'with its mime type');
    assert.ok(html.includes('ratio ratio-16x9'), 'the player keeps its aspect box');
    assert.ok(html.includes('mw-lg'), 'the authored wrapper class rides through');
    assert.ok(video.includes('autoplay') && video.includes('loop') && video.includes('muted'), `the authored playback knobs land: ${video}`);
    assert.ok(video.includes('playsinline'), 'inline playback on mobile, never a takeover');
    assert.ok(!video.includes('controls'), 'controls: false is honored');
    assert.ok(html.includes('No sound, autoplay on'), 'subtext still renders under the typed lane');
    assert.deepStrictEqual(warnings, [], 'the video lane rides the declared demo object: no unknown-arg warning');
  });

  test('a non-autoplay video is muted only when the author says so', async () => {
    const { engine } = makeEngine();

    const off = await engine.parseAndRender(
      '{% section "marketing/hero" %}\ndemo:\n  enabled: true\n  type: video\n  options:\n'
      + '    src: "https://cdn.example.com/demo.mp4"\n    muted: false\n{% endsection %}',
      SITE,
    );
    const offTag = videoTag(off);
    assert.ok(offTag, 'the player renders');
    assert.ok(!offTag.includes('muted'), `authored muted: false carries no muted attribute: ${offTag}`);

    const plain = await engine.parseAndRender(
      '{% section "marketing/hero" %}\ndemo:\n  enabled: true\n  type: video\n  options:\n'
      + '    src: "https://cdn.example.com/demo.mp4"\n{% endsection %}',
      SITE,
    );
    const plainTag = videoTag(plain);
    assert.ok(!plainTag.includes('muted'), `an unauthored click-to-play video keeps its sound: ${plainTag}`);

    const on = await engine.parseAndRender(
      '{% section "marketing/hero" %}\ndemo:\n  enabled: true\n  type: video\n  options:\n'
      + '    src: "https://cdn.example.com/demo.mp4"\n    muted: true\n{% endsection %}',
      SITE,
    );
    assert.ok(videoTag(on).includes('muted'), 'an authored muted: true still lands');

    // Autoplay overrules the author: a hero never makes sound nobody asked for.
    const forced = await engine.parseAndRender(
      '{% section "marketing/hero" %}\ndemo:\n  enabled: true\n  type: video\n  options:\n'
      + '    src: "https://cdn.example.com/demo.mp4"\n    autoplay: true\n    muted: false\n{% endsection %}',
      SITE,
    );
    const forcedTag = videoTag(forced);
    assert.ok(forcedTag.includes('autoplay') && forcedTag.includes('muted'), `autoplay forces muted over an authored false: ${forcedTag}`);
  });

  test('the input lane\'s copy and wrapper never leak onto another demo type', async () => {
    const { engine } = makeEngine();

    const video = await engine.parseAndRender(
      '{% section "marketing/hero" %}\ndemo:\n  enabled: true\n  type: video\n  options:\n'
      + '    src: "https://cdn.example.com/demo.mp4"\n{% endsection %}',
      SITE,
    );
    // The subtext paragraph is the demo module's own line (the hero's `meta` row
    // shares the class and carries the same words as a default bullet).
    assert.ok(!video.includes('omega-hero__meta justify-content-center'), 'no subtext under a plain video: the email-capture copy is the input lane\'s, and brand content is never a theme\'s voice');
    assert.ok(!video.includes('mw-md'), 'and the input card\'s narrow wrapper never squeezes the player');

    // The input lane's own render is untouched: its width default lives inline.
    const input = await engine.parseAndRender(
      '{% section "marketing/hero" %}\ndemo:\n  enabled: true\n  options:\n'
      + '    placeholder: "Your work email"\n{% endsection %}',
      SITE,
    );
    assert.ok(input.includes('<div class="card mw-md mx-auto">'), `the input card keeps its default width: ${input.slice(input.indexOf('<div class="card'), input.indexOf('<div class="card') + 80)}`);
  });

  test('an unauthored video plays nothing on its own: controls, no autoplay', async () => {
    const { engine } = makeEngine();
    const plain = await engine.parseAndRender(
      '{% section "marketing/hero" %}\ndemo:\n  enabled: true\n  type: video\n  options:\n'
      + '    src: "https://cdn.example.com/demo.mp4"\n{% endsection %}',
      SITE,
    );
    const plainTag = videoTag(plain);
    assert.ok(plainTag, 'the player renders');
    assert.ok(plainTag.includes('controls'), 'the visitor drives it: controls are the default');
    assert.ok(!plainTag.includes('autoplay'), 'no motion nobody asked for');

    // Autoplay is muted, always: an authored autoplay never brings sound with it.
    const noisy = await engine.parseAndRender(
      '{% section "marketing/hero" %}\ndemo:\n  enabled: true\n  type: video\n  options:\n'
      + '    src: "https://cdn.example.com/demo.mp4"\n    autoplay: true\n{% endsection %}',
      SITE,
    );
    const noisyTag = videoTag(noisy);
    assert.ok(noisyTag.includes('autoplay') && noisyTag.includes('muted'), `autoplay forces muted: ${noisyTag}`);
  });

  test('the video demo renders in the side placement too, inside the demo column', async () => {
    const { engine, warnings } = makeEngine();
    const html = await engine.parseAndRender(
      '{% section "marketing/hero" %}\ndemo:\n  enabled: true\n  type: video\n  placement: side\n  options:\n'
      + '    src: "https://cdn.example.com/demo.webm"\n    autoplay: true\n    loop: true\n    controls: false\n'
      + '{% endsection %}',
      SITE,
    );

    assert.ok(html.includes('omega-hero--side'), 'the band carries the side modifier');
    const demoAt = html.indexOf('class="omega-hero__demo"');
    assert.ok(demoAt > -1, 'the demo column opens');
    assert.ok(html.slice(demoAt).includes('<video'), 'the player renders in the demo column, not an empty box');
    assert.ok(html.slice(demoAt).includes('data-lazy="@src https://cdn.example.com/demo.webm"'), 'with its source');
    assert.deepStrictEqual(warnings, []);
  });

  // ─── The side demo IS the hero visual ────────────────────────────────────────
  test('demo.placement side renders no centred visual, even an authored one', async () => {
    const { engine, warnings } = makeEngine();
    const html = await engine.parseAndRender(
      '{% section "marketing/hero" %}\nframe:\n  enabled: true\n  title: "ACME · Overview"\n'
      + 'demo:\n  enabled: true\n  type: video\n  placement: side\n  options:\n'
      + '    src: "https://cdn.example.com/demo.webm"\n{% endsection %}',
      SITE,
    );

    assert.ok(html.includes('omega-hero__split'), 'the side split renders');
    assert.ok(html.includes('<video'), 'the side demo IS the hero visual');
    assert.ok(!html.includes('omega-hero__frame'), 'and the centred frame is gone, even authored on');
    assert.ok(!html.includes('omega-mock'), 'the dashboard mock goes with it');
    assert.deepStrictEqual(warnings, []);
  });

  test('a CENTRED video demo suppresses the product frame too: a video IS the hero visual', async () => {
    const { engine, warnings } = makeEngine();
    const html = await engine.parseAndRender(
      '{% section "marketing/hero" %}\nframe:\n  enabled: true\n  title: "ACME · Overview"\n'
      + 'demo:\n  enabled: true\n  type: video\n  placement: bottom\n  options:\n'
      + '    src: "https://cdn.example.com/demo.webm"\n    autoplay: true\n    loop: true\n    muted: true\n    controls: false\n'
      + '{% endsection %}',
      SITE,
    );

    assert.ok(html.includes('<video'), 'the centred video renders');
    assert.ok(!html.includes('omega-hero--side'), 'centred, not side: the placement the veto is about');
    assert.ok(!html.includes('omega-hero__frame'), 'and the floating product frame never stacks under it, authored on or not');
    assert.ok(!html.includes('omega-mock'), 'the dashboard mock goes with it');
    assert.deepStrictEqual(warnings, []);

    // Companion: this is the VIDEO rule, not a demo rule; every other typed
    // lane keeps the centred visual it has always had.
    const input = await engine.parseAndRender(
      '{% section "marketing/hero" %}\nframe:\n  enabled: true\n'
      + 'demo:\n  enabled: true\n  options:\n    placeholder: "Your work email"\n{% endsection %}',
      SITE,
    );
    assert.ok(input.includes('id="hero-demo-form"'), 'the input demo renders');
    assert.ok(input.includes('omega-hero__frame'), 'and keeps its product frame');
    assert.ok(input.includes('omega-mock__topbar'), 'mock and all');
  });

  test('the default placement keeps the centred frame', async () => {
    const { engine } = makeEngine();
    const html = await engine.parseAndRender(
      '{% section "marketing/hero" %}\ndemo:\n  enabled: true\n  options:\n    placeholder: "Your work email"\n{% endsection %}',
      SITE,
    );
    assert.ok(html.includes('omega-hero__frame'), 'the shipped centred visual is untouched');
    assert.ok(html.includes('omega-mock__topbar'), 'with its dashboard mock');
  });

  test('the shipped gallery frames: the video IS the visual, centred and beside', async () => {
    const pages = await buildWith(miniData);

    const centred = pages.get('/test/sections/marketing/hero/frames/video');
    assert.ok(centred, 'the Video variant frame built');
    assert.ok(centred.includes('<video'), 'the authored video type renders');
    assert.ok(centred.includes('sample-demo-1.webm'), 'with the source the variant asks for');
    assert.ok(centred.includes('<em>action</em>'), 'and its authored accent is live text, not dead words under the default rotator');
    assert.ok(!centred.includes('omega-hero__frame'), 'nothing stacks a product frame under a centred video');

    const side = pages.get('/test/sections/marketing/hero/frames/side-placement');
    assert.ok(side, 'the Side placement variant frame built');
    assert.ok(side.includes('omega-hero--side'), 'the side hero renders');
    const demoAt = side.indexOf('class="omega-hero__demo"');
    assert.ok(demoAt > -1, 'the demo column opens');
    assert.ok(side.slice(demoAt).includes('<video'), 'the side hero\'s visual is the video demo');
    assert.ok(!side.includes('omega-hero__frame'), 'and no centred visual beside it');
  });

  test('the shipped gallery frame\'s button args render', async () => {
    const pages = await buildWith(miniData);
    const page = pages.get('/test/sections/marketing/hero/frames/input-capture');
    assert.ok(page, 'the Input capture variant frame built');

    // Only the primary renders here: the section's secondary_button default is
    // enabled: false and the variant never turns it on (the enabled contract).
    const primary = ctaFor(page, 'Get started free');
    assert.ok(primary, 'the variant\'s primary CTA rendered');
    assert.ok(primary.includes('class="btn btn-light btn-lg"'), `its authored class lands: ${primary}`);
    assert.ok(primary.includes('fa-rocket'), 'with the rocket the variant asks for');
    assert.ok(!primary.includes('omega-nudge'), 'and no arrow beside it');
    assert.ok(!page.includes('Explore solutions'), 'the authored secondary stays off: enabled is its own contract');
  });

  // ─── The headline's level is an arg ──────────────────────────────────────────
  test('heading_level renders the headline at the authored level, same classes', async () => {
    const { engine, warnings } = makeEngine();
    const html = await engine.parseAndRender(
      '{% section "marketing/hero" %}\nheadline: "See it running"\nheadline_accent: "below"\nheading_level: 2\n{% endsection %}',
      SITE,
    );

    assert.ok(html.includes('<h2 class="omega-display omega-display--hero"'), `the band's headline is an h2, wearing the hero display classes: ${html.slice(html.indexOf('<h2'), html.indexOf('<h2') + 120)}`);
    assert.ok(html.includes('</h2>'), 'and it closes at the same level');
    assert.ok(!html.includes('<h1'), 'no h1 anywhere in the band');
    assert.ok(html.includes('See it running') && html.includes('<em>below</em>'), 'the copy is untouched');
    assert.deepStrictEqual(warnings, [], 'heading_level is a declared arg: no unknown-arg warning');
  });

  test('the default is h1: an unauthored hero is unchanged', async () => {
    const { engine } = makeEngine();
    const html = await engine.parseAndRender('{% section "marketing/hero" %}', SITE);

    assert.ok(html.includes('<h1 class="omega-display omega-display--hero"'), 'the shipped hero still opens the page');
    assert.ok(!html.includes('<h2 class="omega-display omega-display--hero"'), 'and never demotes itself');
  });

  test('the two-instance composition ships exactly ONE h1', async () => {
    const { engine } = makeEngine();
    const html = await engine.parseAndRender(
      '{% section "marketing/hero" %}\nheadline: "One stack for"\nheadline_accent: "every surface"\n'
      + 'demo:\n  enabled: true\n  type: video\n  placement: side\n  options:\n    src: "https://cdn.example.com/demo.webm"\n'
      + '{% endsection %}\n'
      + '{% section "marketing/hero" %}\nheading_level: 2\nheadline: "The dashboard,"\nheadline_accent: "below the fold"\n'
      + 'badge:\n  text: ""\nprimary_button:\n  enabled: false\nmeta: []\n{% endsection %}',
      SITE,
    );

    assert.strictEqual((html.match(/<h1[\s>]/g) || []).length, 1, 'the page opens on one h1, not two');
    assert.strictEqual((html.match(/<h2[\s>]/g) || []).length, 1, 'the below-fold band takes h2');
    assert.ok(html.includes('One stack for') && html.includes('The dashboard,'), 'both bands render');
  });

  test('the breadcrumb arg renders a labeled trail, current page unlinked', async () => {
    const { engine, warnings } = makeEngine();
    const html = await engine.parseAndRender(
      '{% section "marketing/hero" %}\nbreadcrumb:\n'
      + '  - label: Home\n    href: /\n'
      + '  - label: Industries\n    href: /industries\n'
      + '  - label: HVAC\n    href: /industries/hvac\n'
      + 'headline: "HVAC teams ship with"\nheadline_accent: "ACME"\n{% endsection %}',
      SITE,
    );

    const nav = breadcrumbNav(html);
    assert.ok(nav, `the trail renders in a labeled nav: ${html.slice(0, 400)}`);
    assert.ok(nav.includes('href="/"') && nav.includes('>Home<'), 'the first crumb links');
    assert.ok(nav.includes('href="/industries"') && nav.includes('>Industries<'), 'so does the middle one');
    assert.ok(nav.includes('HVAC'), 'the current page is in the trail');
    assert.ok(!nav.includes('href="/industries/hvac"'), 'but it is NOT a link: it is the page you are on');
    assert.ok(nav.includes('aria-current="page"'), 'and it says so');

    // Above the headline cluster, not below it.
    assert.ok(html.indexOf('aria-label="Breadcrumb"') < html.indexOf('omega-display--hero'), 'the trail sits above the headline cluster');
    assert.deepStrictEqual(warnings, [], 'breadcrumb is a declared arg: no unknown-arg warning');
  });

  test('no breadcrumb arg renders nothing: zero change to existing pages', async () => {
    const { engine } = makeEngine();
    const html = await engine.parseAndRender('{% section "marketing/hero" %}', SITE);

    assert.strictEqual(breadcrumbNav(html), null, 'no nav');
    assert.ok(!html.includes('Breadcrumb'), 'and no trace of the mechanism');

    const emptied = await engine.parseAndRender(
      '{% section "marketing/hero" %}\nbreadcrumb: []\n{% endsection %}',
      SITE,
    );
    assert.strictEqual(breadcrumbNav(emptied), null, 'an emptied trail renders nothing either');
  });

  test('the shipped gallery frame renders the trail', async () => {
    const pages = await buildWith(miniData);
    const page = pages.get('/test/sections/marketing/hero/frames/breadcrumb');
    assert.ok(page, 'the Breadcrumb variant frame built');
    assert.ok(page.includes('aria-label="Breadcrumb"'), 'with its labeled nav');
    assert.ok(page.includes('aria-current="page"'), 'and the current page unlinked');
  });
});
