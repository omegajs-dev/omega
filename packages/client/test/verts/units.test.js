/**
 * verts tests: the fallback ladder's units, mounted in a real page. A house unit
 * loads its frame from the ad server the case's route stands for, and speaks to
 * the page as that frame really does; a promo is its own sandboxed document.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { describe, test, before, clientPage, PAGE_CONFIG, SRC, SPAWN_TIMEOUT } = require('../lib/door.js');

const modules = {
  verts: path.join(SRC, 'modules', 'verts.js'),
  client: path.join(SRC, 'index.js'),
  page: path.join(__dirname, '..', 'lib', 'page', 'verts.js'),
  consent: path.join(__dirname, '..', 'lib', 'page', 'consent.js'),
};

const SOURCE = 'https://verts.example.com';
const SERVE = `${SOURCE}/omega/verts/serve`;
const PROMO_SITE = 'https://omegajs.dev/';
const ADSENSE = 'https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js';

// Config with an in-house source + the RESOLVED company section (the
// brand types `company: { id }` and the loader fills the rest)
const ADS_CONFIG = {
  ...PAGE_CONFIG,
  company: { id: 'parentco', name: 'ParentCo', url: 'https://parentco.example.com', images: {}, cloud: { config: { projectId: 'parentco-prod' } } },
  advertising: {
    providers: { inhouse: { source: `${SOURCE}/` } },
    fallback: 'inhouse',
    tags: ['music', 'audio-tools'],
  },
};

// An empty advertising block: no source and no fallback, so every ladder ends at the promo
const NO_SOURCE = { ...ADS_CONFIG, advertising: {} };

// The same source, with Google's ads ahead of it
const GOOGLE_PROVIDERS = {
  adsense: { client: 'ca-pub-1234567890', displaySlot: '1111111111' },
  inhouse: { source: `${SOURCE}/` },
};
const WITH_GOOGLE = { ...ADS_CONFIG, advertising: { providers: GOOGLE_PROVIDERS, fallback: 'inhouse' } };

// What a visitor answers on ads. Analytics says the opposite each time, so no case passes by reading that.
const YES = { analytics: false, marketing: true };
const NO = { analytics: true, marketing: false };

// Google's script as the network answers it: every slot handed to it hears <status>, `filled` or `unfilled`.
const googleSays = (status) => ({
  body: `window.adsbygoogle = { push: () => document.querySelectorAll('ins.adsbygoogle').forEach(($ins) => $ins.setAttribute('data-ad-status', '${status}')) };`,
});

// The ad server's answers: nothing to show, or a frame that posts <messages> to its host.
const NO_FILL = { status: 204 };
const says = (...messages) => ({ body: `<script>${messages.map((message) => `parent.postMessage(${JSON.stringify(message)}, '*');`).join('')}</script>` });
const dimensions = (height) => ({ type: 'omega-vert:set-dimensions', height });

// The least a page must wait past for a unit nobody answers.
const LONG = 60000;

/** A page with one host, its client booted on <config>, the ad server answering <serve>. */
const vertPage = ({ config = ADS_CONFIG, serve = NO_FILL, routes = {}, html = '<div id="host"></div>', ...options } = {}) => clientPage({
  ...options, html, modules, config, routes: { [SERVE]: serve, ...routes },
});

/** Render one house unit into the page's host: what `look` then reads is the host's frame. */
const renderHouse = (call, options) => call(({ omega, page }, given) => {
  const { calls, ...callbacks } = page.callbacks();
  window.heard = page.heard();
  window.calls = calls;
  window.unit = omega.verts.renderHouse(page.host(), { ...given, ...callbacks }).unit;
}, options);

const renderPromo = (call, options) => call(({ omega, page }, given) => {
  const { calls, ...callbacks } = page.callbacks();
  window.heard = page.heard();
  window.calls = calls;
  window.unit = omega.verts.renderPromo(page.host(), { ...given, ...callbacks }).unit;
}, options);

/** The host's frame, the callbacks so far, and the unit's own two marks. */
const look = (call) => call(({ page }) => ({
  frame: page.frame(),
  calls: window.calls,
  heard: window.heard.length,
  filled: window.unit.filled,
  destroyed: window.unit.destroyed,
}));

/**
 * A website's page whose config names Google's ads, <answer> its visitor's before a slot is drawn (none: the page
 * has no record to ask). `draw` runs the ladder in a host, `say` gives another answer once the page has heard it,
 * `holds` names what stands in a host (`google`, `house`, `promo`), and `asked` counts the requests to Google.
 */
async function googlePage({ config = WITH_GOOGLE, answer = null, google = googleSays('filled'), ...options } = {}) {
  const { call, requests, ...opened } = await vertPage({ ...options, config, routes: { [ADSENSE]: google } });
  if (answer) await call(({ omega, consent }, first) => { window.answer = consent.giveRecord(omega, first); }, answer);

  return {
    ...opened,
    call,
    requests,
    asked: () => requests(ADSENSE).length,
    draw: (selector = '#host') => call(async ({ omega, page }, name, timeout) => {
      await omega.verts.render(page.host(name), { type: 'display', fillTimeout: timeout });
      await page.drawn();
    }, selector, LONG),
    say: (next) => call(async ({ page }, given) => {
      window.answer(given);
      await page.drawn();
    }, next),
    holds: (selector = '#host') => call(({ page }, name) => Array.from(page.host(name).children, ({ tagName, className }) => {
      if (tagName === 'INS') return 'google';
      return className === 'omega-vert-promo' ? 'promo' : 'house';
    }), selector),
  };
}

/** The destination of a promo document's link. */
const promoLink = (srcdoc) => new URL(/<a class="omega-vert" id="omega-vert" href="([^"]*)"/.exec(srcdoc)[1].replace(/&amp;/g, '&'));

describe('verts', () => {
  let verts;

  before(async () => { verts = await import('../../src/modules/verts.js'); });

  test('Verts Module > size + clamp helpers > resolveSizePx resolves presets from the one table', () => {
    assert.strictEqual(verts.resolveSizePx('banner'), 150);
    assert.strictEqual(verts.resolveSizePx('leaderboard'), 90);
    assert.strictEqual(verts.resolveSizePx('rectangle'), 250);
    assert.strictEqual(verts.resolveSizePx('large-rectangle'), 600);
    assert.strictEqual(verts.resolveSizePx('skyscraper'), 600);
  });

  test('Verts Module > size + clamp helpers > resolveSizePx accepts raw px and rejects junk', () => {
    assert.strictEqual(verts.resolveSizePx('300'), 300);
    assert.strictEqual(verts.resolveSizePx(''), null);
    assert.strictEqual(verts.resolveSizePx('huge'), null);
    assert.strictEqual(verts.resolveSizePx('-5'), null);
  });

  test('Verts Module > size + clamp helpers > clampHeight clamps to the unit max and the global ceiling', () => {
    assert.strictEqual(verts.clampHeight(120, 250), 120);
    assert.strictEqual(verts.clampHeight(9000, 250), 250);
    assert.strictEqual(verts.clampHeight(99999, null), 1200);
    assert.strictEqual(verts.clampHeight('nope', 250), null);
    assert.strictEqual(verts.clampHeight(0, 250), null);
  });

  test('Verts Module > the terminal promo lane > a short slot drops the pitch line so the copy never overflows', () => {
    const short = verts.buildPromoDocument(90);
    const tall = verts.buildPromoDocument(250);
    assert.ok(!short.includes('full-stack JavaScript framework'));
    assert.ok(short.includes('Built with OMEGA'));
    assert.ok(short.includes('omegajs.dev'));
    assert.ok(tall.includes('full-stack JavaScript framework'));
  });

  test('Verts Module > the terminal promo lane > carries the resolved theme across the frame boundary, literals either way', () => {
    const dark = verts.buildPromoDocument(250, 'dark');
    const unthemed = verts.buildPromoDocument(250);

    assert.ok(dark.includes('<html lang="en" data-theme="dark">'));
    assert.ok(unthemed.includes('<html lang="en">'), 'no theme follows the OS');
    assert.ok(unthemed.includes('prefers-color-scheme: dark'));
    assert.ok(!dark.includes('var(--omega-surface'), 'page tokens do not cross the boundary');
    assert.ok(dark.includes('#16181d'), 'literal colours only');
  });

  test('Verts Module > the terminal promo lane > the promo document IS the shared renderer, fed the house promo data', async () => {
    const { renderVertDocument, OMEGA_ACCENT } = await import('../../src/modules/vert-document.js');

    const promo = verts.buildPromoDocument(250, 'dark', 'https://host.example', '', 0, 'test');
    const direct = renderVertDocument({
      id: verts.PROMO_ID,
      href: verts.promoHref('', 'test'),
      title: 'Built with OMEGA',
      description: 'The full-stack JavaScript framework for web, backend, desktop, and extensions.',
      button: 'Visit omegajs.dev',
      imageMarkup: promo.match(/<svg[\s\S]*?<\/svg>/)[0],
      theme: 'dark',
      height: 250,
      accent: OMEGA_ACCENT,
      targetOrigin: 'https://host.example',
    });

    assert.strictEqual(promo, direct, 'the promo takes the same pipeline a served vert takes');
  });

  test('Verts Module > the terminal promo lane > wears the media-row look: thumb, copy, hairline, label + cta, content-sized', () => {
    const doc = verts.buildPromoDocument(250);

    assert.ok(doc.includes('class="omega-vert-row"'), 'the media row');
    assert.ok(doc.includes('class="omega-vert-thumb"'), 'thumbnail slot');
    assert.ok(doc.includes('class="omega-vert-rule"'), 'the hairline');
    assert.ok(doc.includes('class="omega-vert-foot"'), 'the bottom row');
    assert.ok(doc.includes('<span class="omega-vert-label">Sponsored</span>'), 'the muted sponsored label');
    assert.ok(doc.includes('<span class="omega-vert-button">Visit omegajs.dev</span>'), 'the accent cta button');
    assert.ok(doc.includes('#4f46e5'), 'the promo passes the omega indigo accent');
    assert.ok(!/height: \d+px/.test(doc.replace(/height: 32px|height: 56px|height: 1px/g, '')), 'content-sized: no reserved height is baked into the card');
  });

  test('Verts Module > click tracking + utm > tags the promo destination with the vert utm set, the slot as utm_content when it is sized', () => {
    const sized = promoLink(verts.buildPromoDocument(90, '', '*', 'leaderboard', 0, 'test'));
    assert.strictEqual(sized.origin + sized.pathname, PROMO_SITE);
    assert.deepStrictEqual(Object.fromEntries(sized.searchParams), {
      utm_source: 'test', utm_medium: 'omega-vert', utm_campaign: 'omega-promo', utm_content: 'leaderboard',
    }, 'only the utm set rides along, the host brand id its source');

    const unsized = promoLink(verts.buildPromoDocument(250));
    assert.strictEqual(unsized.searchParams.get('utm_content'), null);
    assert.strictEqual(unsized.searchParams.get('utm_medium'), 'omega-vert');
  });

  test('Verts Module > module surface > should hang off the instance as verts', async () => {
    const { call } = await vertPage();
    const names = ['render', 'renderHouse', 'resolveSource'];
    assert.deepStrictEqual(await call(({ omega }, asked) => asked.filter((name) => typeof omega.verts[name] === 'function'), names), names);
  });

  test('Verts Module > source resolution > resolves a URL, \'self\' and \'company\' through the api derivation, and nothing else', async () => {
    const { call } = await vertPage();
    const resolved = (config, ...sources) => call(async ({ omega }, given, asked) => {
      await omega.initialize(given);
      return { api: omega.getApiUrl(), sources: asked.map((source) => omega.verts.resolveSource(source)) };
    }, config, sources);

    const { api, sources } = await resolved(ADS_CONFIG, null, 'https://other.example.com///', 'self', 'company', 'sideways');
    assert.ok(api.includes('api.'));
    assert.deepStrictEqual(sources, [SOURCE, 'https://other.example.com', api, 'https://api.parentco.example.com', null], 'trailing slashes are stripped');

    const onPages = { ...ADS_CONFIG, company: { ...ADS_CONFIG.company, url: 'https://parentco.github.io/parentco-web' } };
    assert.deepStrictEqual(
      (await resolved(onPages, 'company')).sources,
      ['https://us-central1-parentco-prod.cloudfunctions.net/omega_api'],
      'a company on a default Pages host answers at its project\'s functions address',
    );

    const { company, ...withoutCompany } = ADS_CONFIG;
    assert.deepStrictEqual((await resolved(withoutCompany, 'company')).sources, [null], 'no resolved company url');
    const { advertising, ...withoutAdvertising } = ADS_CONFIG;
    assert.deepStrictEqual((await resolved(withoutAdvertising, null)).sources, [null], 'nothing configured');
  });

  test('Verts Module > own page > two instances side by side each read and mount on their own document', async () => {
    const { call } = await vertPage();
    const seen = await call(async ({ client }, config) => {
      const build = async (theme) => {
        const doc = document.implementation.createHTMLDocument();
        if (theme) doc.documentElement.setAttribute('data-bs-theme', theme);
        const omega = new client.Omega(doc);
        await omega.initialize(config);
        return omega;
      };
      const both = [await build('dark'), await build('')];
      return both.map(({ doc, verts: engine }) => ({
        theme: engine.pageTheme(),
        own: [engine.renderHouse, engine.renderPromo].map((render) => (
          render.call(engine, doc.createElement('div'), {}).unit.$iframe.ownerDocument === doc
        )),
      }));
    }, ADS_CONFIG);

    assert.deepStrictEqual(seen, [{ theme: 'dark', own: [true, true] }, { theme: '', own: [true, true] }]);
  });

  test('Verts Module > the ladder (render) > house, a display type with no provider, and an unknown type all land on the house lane', async () => {
    const { call } = await vertPage();
    const lanes = await call(async ({ omega }, timeout) => {
      const ended = [];
      for (const type of ['house', 'display', 'sideways']) {
        ended.push((await omega.verts.render(document.createElement('div'), { type, fillTimeout: timeout })).lane);
      }
      return ended;
    }, LONG);
    assert.deepStrictEqual(lanes, ['house', 'house', 'house']);
  });

  test('Verts Module > the ladder (render) > no provider + no fallback → the terminal promo lane', async () => {
    const { call } = await vertPage({ config: { ...ADS_CONFIG, advertising: { providers: {} } } });
    const seen = await call(async ({ omega, page }) => {
      const { calls, ...callbacks } = page.callbacks();
      const { lane } = await omega.verts.render(page.host(), { type: 'display', ...callbacks });
      return { lane, calls: calls.map(([name]) => name) };
    });
    assert.deepStrictEqual(seen, { lane: 'promo', calls: ['no-fill', 'promo'] }, 'no-fill still reports first, nothing was sold');
  });

  // The adsense block has ONE switch, the client id: a configured client means
  // this surface renders units off it. A config still carrying the old split
  // gates (`units`, a provider-level `enabled`) changes nothing: the lane runs.
  test('Verts Module > the ladder (render) > a configured client id runs the provider lane: no second gate switches it off', async () => {
    const { call, requests } = await vertPage({
      // Google's tag, which fills nothing here
      routes: { [ADSENSE]: { body: '' } },
      config: {
        ...ADS_CONFIG,
        advertising: {
          providers: {
            adsense: { client: 'ca-pub-1234567890', displaySlot: '1111111111', units: false, enabled: false },
            inhouse: { source: `${SOURCE}/` },
          },
          fallback: 'inhouse',
        },
      },
    });
    const seen = await call(async ({ omega, page, consent }, answer) => {
      consent.giveRecord(omega, answer);
      const added = [];
      new MutationObserver((records) => records.forEach(({ addedNodes }) => addedNodes.forEach(({ className }) => added.push(className))))
        .observe(page.host(), { childList: true });
      const { lane } = await omega.verts.render(page.host(), { type: 'display', fillTimeout: 10 });
      await page.turn();
      return { lane, added, left: page.host().querySelectorAll('ins').length };
    }, YES);

    assert.deepStrictEqual(requests(ADSENSE).map(({ query }) => query.client), ['ca-pub-1234567890'], 'the script is asked for once');
    assert.strictEqual(seen.added[0], 'adsbygoogle', 'the ad unit is built for every site that names a client id');
    // Nothing fills the <ins>, so the ladder still falls through: the
    // proof here is that it went THROUGH the provider lane to get there.
    assert.deepStrictEqual([seen.lane, seen.left], ['house', 0]);
  });

  for (const [named, options, ours] of [
    ['a no to marketing leaves the slot to the own ad', { answer: NO }, 'house'],
    [
      'a no to marketing leaves the slot to omega\'s promotion where no fallback is set',
      { answer: NO, config: { ...WITH_GOOGLE, advertising: { providers: GOOGLE_PROVIDERS } } },
      'promo',
    ],
    ['a website page with no consent record to ask counts as a no', {}, 'house'],
  ]) {
    test(`Verts Module > Google's ads and the visitor's answer > ${named}, and Google is never asked`, async () => {
      const { draw, holds, asked } = await googlePage(options);
      await draw();
      assert.deepStrictEqual({ holds: await holds(), asked: asked() }, { holds: [ours], asked: 0 });
    });
  }

  test('Verts Module > Google\'s ads and the visitor\'s answer > a yes changes nothing on a slot of the type house', async (t) => {
    const { call, holds, asked } = await googlePage({ answer: NO, html: '<div id="host" data-omega-vert="house"></div>' });
    await call(({ omega, page }, timeout) => { omega.verts.mount(page.host(), { fillTimeout: timeout }); }, LONG);
    await t.waitFor(async () => assert.deepStrictEqual(await holds(), ['house']), { timeout: SPAWN_TIMEOUT });

    const kept = await call(async ({ page }, answer) => {
      const $frame = page.host().firstChild;
      window.answer(answer);
      await page.drawn();
      return page.host().childNodes.length === 1 && page.host().firstChild === $frame;
    }, YES);
    assert.deepStrictEqual({ kept, asked: asked() }, { kept: true, asked: 0 });
  });

  test('Verts Module > Google\'s ads and the visitor\'s answer > a yes ends the own ad of each waiting slot as it comes near, and asks for the script once', async (t) => {
    const { call, clock, draw, say, holds, asked } = await googlePage({
      answer: NO, html: '<div id="host"></div><div style="height: 5000px"></div><div id="far"></div>',
    });
    await draw('#host');
    await draw('#far');
    assert.deepStrictEqual([await holds('#host'), await holds('#far'), asked()], [['house'], ['house'], 0]);

    await say(YES);
    await t.waitFor(async () => assert.deepStrictEqual(await holds('#host'), ['google']), { timeout: SPAWN_TIMEOUT });
    assert.deepStrictEqual(await holds('#far'), ['house'], 'the one far below keeps its own ad');

    await call(({ page }) => window.scrollTo(0, page.host('#far').offsetTop - window.innerHeight - 100));
    await t.waitFor(async () => assert.deepStrictEqual(await holds('#far'), ['google']), { timeout: SPAWN_TIMEOUT });
    assert.strictEqual(asked(), 1);

    // An own ad nobody answered hands its slot to the promotion once its time is up, unless it has ended
    await clock.pause();
    await clock.advance(LONG * 2);
    assert.deepStrictEqual([await holds('#host'), await holds('#far')], [['google'], ['google']]);
  });

  test('Verts Module > Google\'s ads and the visitor\'s answer > a yes builds nothing for a waiting slot that has left the page', async () => {
    const { call, draw, asked } = await googlePage({ answer: NO });
    await draw();
    const built = await call(async ({ page }, answer) => {
      const $host = page.host();
      $host.remove();
      window.answer(answer);
      await page.drawn();
      return $host.querySelectorAll('ins').length;
    }, YES);
    assert.deepStrictEqual({ built, asked: asked() }, { built: 0, asked: 0 });
  });

  test('Verts Module > Google\'s ads and the visitor\'s answer > the own ad is back when Google has none to give after a yes', async (t) => {
    const { requests, draw, say, holds, asked } = await googlePage({ answer: NO, google: googleSays('unfilled') });
    await draw();
    assert.deepStrictEqual([asked(), requests(SERVE).length], [0, 1]);

    await say(YES);
    await t.waitFor(() => assert.strictEqual(requests(SERVE).length, 2, 'the ad server is asked again'), { timeout: SPAWN_TIMEOUT });
    assert.deepStrictEqual([await holds(), asked()], [['house'], 1]);
  });

  test('Verts Module > Google\'s ads and the visitor\'s answer > a no after a yes keeps Google\'s ad on the page, and the next slot shows an own ad', async () => {
    const { draw, say, holds } = await googlePage({ answer: YES, html: '<div id="host"></div><div id="next"></div>' });
    await draw('#host');
    await say(NO);
    await draw('#next');
    assert.deepStrictEqual([await holds('#host'), await holds('#next')], [['google'], ['house']]);
  });

  test('Verts Module > Google\'s ads and the visitor\'s answer > a no while Google\'s script is still on its way leaves the slot to the own ad', async (t) => {
    const script = Promise.withResolvers();
    const { call, draw, say, holds, asked } = await googlePage({ answer: NO, google: () => script.promise });
    await draw();
    await say(YES);
    await t.waitFor(() => assert.strictEqual(asked(), 1), { timeout: SPAWN_TIMEOUT });

    await say(NO);
    script.resolve(googleSays('filled'));
    await call(async ({ page }) => {
      await page.until(() => window.adsbygoogle !== undefined);
      await page.drawn();
    });
    assert.deepStrictEqual(await holds(), ['house']);
  });

  test('Verts Module > unmount > ends a live own ad and empties its element, which can then be mounted again', async (t) => {
    const { call } = await vertPage({ serve: says(dimensions(100)), html: '<div id="host" data-omega-vert="house"></div>' });
    const mount = () => call(({ omega, page }, timeout) => {
      const { calls, ...callbacks } = page.callbacks();
      window.calls = calls;
      omega.verts.mount(page.host(), { ...callbacks, fillTimeout: timeout });
    }, LONG);
    const filled = () => t.waitFor(async () => assert.deepStrictEqual(await call(() => window.calls), [['fill', { height: 100 }]]), { timeout: SPAWN_TIMEOUT });
    await mount();
    await filled();

    const seen = await call(({ omega, page }, origin, data) => {
      // What the frame said last can still be on its way as its slot ends, which no input brings
      // about: the page then hears it from no frame, so it is told here in that form
      const late = () => window.dispatchEvent(new MessageEvent('message', { data, origin }));
      late();
      const live = window.calls.length;
      omega.verts.unmount(page.host());
      late();
      return { live, ended: window.calls.length, left: page.host().childNodes.length };
    }, SOURCE, { type: 'omega-vert:click', id: 'vert123' });
    assert.deepStrictEqual(seen, { live: 2, ended: 2, left: 0 }, 'a click counts while the ad is live, and no more once it has ended');

    await mount();
    await filled();
  });

  test('Verts Module > house unit > mounts a sandboxed iframe pointed at /omega/verts/serve, its URL carrying the slot, the host and the brand', async () => {
    const { call, requests } = await vertPage({ html: '<div id="host" style="width: 344px"></div>' });
    await renderHouse(call, { size: 'rectangle', vertId: 'vert123', tags: ['dev'], fillTimeout: LONG });
    const { frame } = await look(call);

    assert.strictEqual(requests(SERVE)[0].url, frame.src, 'the frame really asks for it');
    const { t, ...query } = requests(SERVE)[0].query;
    assert.deepStrictEqual(query, { parent: 'brand.test', brand: 'test', tags: 'dev', vertId: 'vert123', height: '250', width: '344' });
    assert.strictEqual(frame.attributes.sandbox, verts.IFRAME_SANDBOX);
    assert.strictEqual(await call(({ page }) => page.host().style.maxHeight), '250px');
  });

  test('Verts Module > house unit > tags default to advertising.tags, and a brand with no id sends no brand param', async () => {
    const { call } = await vertPage();
    const query = await call(({ omega, page }, timeout) => {
      // The boot fills a default brand id, so it is taken off the instance after
      omega.config.brand = { name: 'No Id' };
      omega.verts.renderHouse(page.host(), { fillTimeout: timeout });
      return Object.fromEntries(new URL(page.frame().src).searchParams);
    }, LONG);
    assert.strictEqual(query.tags, 'music,audio-tools');
    assert.strictEqual('brand' in query, false, 'so the backend falls back to the parent host');
  });

  test('Verts Module > house unit: message validation > sizes the frame to the served card, as its own document reports it', async (t) => {
    const { renderVertDocument } = await import('../../src/modules/vert-document.js');
    const { call } = await vertPage({ serve: { body: renderVertDocument({ id: 'vert123', title: 'A vert', button: 'Go', height: 250 }) } });
    await renderHouse(call, { size: 'rectangle', fillTimeout: LONG });

    await t.waitFor(async () => assert.strictEqual((await look(call)).filled, true), { timeout: SPAWN_TIMEOUT });
    const { frame, calls } = await look(call);
    assert.strictEqual(calls[0][0], 'fill');
    assert.strictEqual(frame.height, `${calls[0][1].height}px`);
    assert.ok(calls[0][1].height < 250, `the card is content-sized under its slot: ${frame.height}`);
  });

  test('Verts Module > house unit: message validation > clamps an oversized report to the size preset', async (t) => {
    const { call } = await vertPage({ serve: says(dimensions(9000)) });
    await renderHouse(call, { size: 'rectangle', fillTimeout: LONG });
    await t.waitFor(async () => assert.strictEqual((await look(call)).filled, true), { timeout: SPAWN_TIMEOUT });
    assert.strictEqual((await look(call)).frame.height, '250px');
  });

  // Two ways to be another: the unit's own frame sent on to a page of another origin, and
  // another frame of the host's, from the very origin the unit's ads come from.
  for (const [named, serve, beside] of [
    ['the wrong origin', { body: '<script>location.replace("https://evil.example.com/")</script>' }, null],
    ['a frame that is not its own', NO_FILL, `${SOURCE}/elsewhere`],
  ]) {
    test(`Verts Module > house unit: message validation > ignores messages from ${named}`, async (t) => {
      const speaks = says(dimensions(200), { type: 'omega-vert:click', id: 'vert123' });
      const { call } = await vertPage({ serve, routes: { 'https://evil.example.com/': speaks, [`${SOURCE}/elsewhere`]: speaks } });
      await renderHouse(call, { size: 'rectangle', fillTimeout: LONG });
      if (beside) await call((loaded, src) => document.body.append(Object.assign(document.createElement('iframe'), { src })), beside);

      await t.waitFor(async () => assert.strictEqual((await look(call)).heard, 2), { timeout: SPAWN_TIMEOUT });
      const { frame, filled, calls } = await look(call);
      assert.deepStrictEqual([frame.height, filled, calls], ['', false, []]);
    });
  }

  test('Verts Module > house unit: message validation > ignores unusable heights and unknown message types', async (t) => {
    const { call } = await vertPage({ serve: says(dimensions('NaN'), { type: 'omega-vert:self-destruct' }) });
    await renderHouse(call, { size: 'rectangle', fillTimeout: LONG });
    await t.waitFor(async () => assert.strictEqual((await look(call)).heard, 2), { timeout: SPAWN_TIMEOUT });
    const { frame, filled, calls } = await look(call);
    assert.deepStrictEqual([frame.height, filled, calls], ['', false, []]);
  });

  test('Verts Module > click tracking + utm > a house click reaches onClick and fires the host-side analytics event, once, and no other message does', async (t) => {
    const { call } = await vertPage({ serve: says(dimensions(120), { type: 'omega-vert:click', id: 'vert123' }) });
    await call(({ omega, page }) => { window.events = page.callsOf(omega.analytics, 'event'); });
    await renderHouse(call, { size: 'banner', fillTimeout: LONG });

    await t.waitFor(async () => assert.strictEqual((await look(call)).heard, 2), { timeout: SPAWN_TIMEOUT });
    assert.deepStrictEqual((await look(call)).calls, [['fill', { height: 120 }], ['click', { id: 'vert123' }]]);
    assert.deepStrictEqual(await call(() => window.events), [['vert_click', {
      vert_id: 'vert123',
      vert_lane: 'house',
      vert_campaign: 'vert123',
      vert_slot: 'banner',
      vert_source: 'brand.test',
    }]]);
  });

  test('Verts Module > house unit: no fill > emits onNoFill and hands the host to the promo when no dimensions arrive within the fill timeout', async (t) => {
    const { call } = await vertPage();
    await renderHouse(call, { size: 'rectangle', fillTimeout: 30 });

    await t.waitFor(async () => assert.strictEqual((await look(call)).destroyed, true), { timeout: SPAWN_TIMEOUT });
    const { frame, calls } = await look(call);
    assert.deepStrictEqual(calls.map(([name]) => name), ['no-fill', 'promo']);
    assert.strictEqual(frame.className, 'omega-vert-promo');
    assert.strictEqual(await call(({ page }) => getComputedStyle(page.host()).display), 'block', 'the host stays visible');
  });

  test('Verts Module > house unit: no fill > a filled unit never no-fill collapses', async (t) => {
    const { call, clock } = await vertPage({ serve: says(dimensions(100)) });
    await renderHouse(call, { fillTimeout: LONG });
    await t.waitFor(async () => assert.strictEqual((await look(call)).filled, true), { timeout: SPAWN_TIMEOUT });

    await clock.pause();
    await clock.advance(LONG * 2);
    const { calls, destroyed } = await look(call);
    assert.deepStrictEqual([calls.map(([name]) => name), destroyed], [['fill'], false]);
  });

  test('Verts Module > house unit: no fill > renderHouse with no resolvable source goes straight to the promo', async () => {
    const { call } = await vertPage({ config: NO_SOURCE });
    await renderHouse(call, {});
    const { frame, calls } = await look(call);
    assert.deepStrictEqual(calls.map(([name]) => name), ['no-fill', 'promo']);
    assert.strictEqual(frame.className, 'omega-vert-promo');
  });

  test('Verts Module > house unit: no fill > no-fill then promo bubble from the host as omega-vert:<name> DOM events, for a page that set no callback', async () => {
    const { call } = await vertPage({ config: NO_SOURCE });
    const events = await call(({ omega, page }) => {
      const seen = [];
      for (const name of ['no-fill', 'promo']) {
        document.addEventListener(`omega-vert:${name}`, (event) => seen.push([event.type, event.target === page.host(), event.detail]));
      }
      omega.verts.renderHouse(page.host(), {});
      return seen;
    });
    assert.deepStrictEqual(events, [['omega-vert:no-fill', true, {}], ['omega-vert:promo', true, {}]]);
  });

  test('Verts Module > element binding (data-omega-vert) > parseElementOptions reads the data-omega-vert vocabulary, a bare element a display unit', async () => {
    const { call } = await vertPage({
      html: '<div id="host"></div><div id="full" data-omega-vert="house" data-omega-vert-size="banner" data-omega-vert-id="promo1" data-omega-vert-tags=" dev, news ,"></div>',
    });
    const options = await call(({ omega, page }) => ['#full', '#host'].map((name) => omega.verts.parseElementOptions(page.host(name))));
    assert.deepStrictEqual(options, [
      { type: 'house', size: 'banner', vertId: 'promo1', theme: '', tags: ['dev', 'news'] },
      { type: 'display', size: '', vertId: '', theme: '', tags: [] },
    ]);
  });

  const THEMED = '<div id="host" data-omega-vert="house"></div><div id="pinned" data-omega-vert="display" data-omega-vert-theme="light"></div>';

  test('Verts Module > element binding (data-omega-vert) > a unit follows the PAGE theme, and a host pin beats it', async () => {
    const { call } = await vertPage({ html: `<html data-bs-theme="dark">${THEMED}` });
    const seen = await call(({ omega, page }) => {
      const themes = [omega.verts.pageTheme(), ...['#host', '#pinned'].map((name) => omega.verts.parseElementOptions(page.host(name)).theme)];
      document.documentElement.removeAttribute('data-bs-theme');
      return [...themes, omega.verts.pageTheme()];
    });
    assert.deepStrictEqual(seen, ['dark', 'dark', 'light', ''], 'nothing stamped leaves the frame on the OS branch');
  });

  test('Verts Module > element binding (data-omega-vert) > the page theme rides the house serve URL', async (t) => {
    const { call, requests } = await vertPage({ html: `<html data-bs-theme="dark">${THEMED}` });
    await call(({ omega, page }) => { omega.verts.mount(page.host()); });
    await t.waitFor(() => assert.strictEqual(requests(SERVE).length, 1), { timeout: SPAWN_TIMEOUT });
    assert.strictEqual(requests(SERVE)[0].query.theme, 'dark');
  });

  test('Verts Module > element binding (data-omega-vert) > the page theme stamps the promo, a FLIP re-stamps live promo frames, and a pinned host is left alone', async (t) => {
    const { call } = await vertPage({ config: NO_SOURCE, html: `<html data-bs-theme="light">${THEMED}` });
    const themes = () => call(({ page }) => ['#host', '#pinned'].map((name) => /<html lang="en" data-theme="(\w+)">/.exec(page.frame(page.host(name))?.srcdoc)?.[1]));
    await call(({ omega }) => { omega.verts.bind(); });
    await t.waitFor(async () => assert.deepStrictEqual(await themes(), ['light', 'light']), { timeout: SPAWN_TIMEOUT });

    // the user flips the page to dark
    await call(() => { document.documentElement.setAttribute('data-bs-theme', 'dark'); });
    await t.waitFor(async () => assert.deepStrictEqual(await themes(), ['dark', 'light']), { timeout: SPAWN_TIMEOUT });
  });

  test('Verts Module > element binding (data-omega-vert) > mount arms immediately without IntersectionObserver, attributes drive the ladder, options win, and it is idempotent', async () => {
    const { call } = await vertPage({
      html: '<div id="host" data-omega-vert="house" data-omega-vert-size="banner" data-omega-vert-tags="dev" data-omega-vert-id="attr-ad"></div>',
    });
    const seen = await call(async ({ omega, page }, timeout) => {
      // A browser with no observer of its own
      delete window.IntersectionObserver;
      const { lane } = await omega.verts.mount(page.host(), { vertId: 'opt-ad', fillTimeout: timeout });
      const again = await omega.verts.mount(page.host(), { fillTimeout: timeout });
      const { tags, height, vertId } = Object.fromEntries(new URL(page.frame().src).searchParams);
      return { lane, again, query: { tags, height, vertId }, frames: page.host().children.length };
    }, LONG);
    assert.deepStrictEqual(seen, { lane: 'house', again: null, query: { tags: 'dev', height: '150', vertId: 'opt-ad' }, frames: 1 });
  });

  test('Verts Module > element binding (data-omega-vert) > bind scans [data-omega-vert] under a root and mounts each once', async (t) => {
    const { call } = await vertPage({ config: NO_SOURCE, html: `<main>${THEMED}</main><div id="outside" data-omega-vert="house"></div>` });
    const bound = await call(({ omega }) => [1, 2].map(() => omega.verts.bind(document.querySelector('main')).map(({ id }) => id)));
    assert.deepStrictEqual(bound, [['host', 'pinned'], []], 'a re-bind mounts nothing new');

    const frames = () => call(({ page }) => ['#host', '#pinned', '#outside'].map((name) => page.frame(page.host(name))?.className ?? null));
    await t.waitFor(async () => assert.deepStrictEqual(
      await frames(), ['omega-vert-promo', 'omega-vert-promo', null], 'the exhausted ladder rendered the promo',
    ), { timeout: SPAWN_TIMEOUT });
  });

  test('Verts Module > element binding (data-omega-vert) > an armed-but-not-intersecting unit runs NOTHING until it nears the viewport', async (t) => {
    const { call } = await vertPage({ config: NO_SOURCE, html: '<div style="height: 5000px"></div><div id="host" data-omega-vert="house"></div>' });
    const armed = await call(async ({ omega, page }) => {
      const answer = omega.verts.mount(page.host());
      await page.drawn();
      return { answer, frame: page.frame() };
    });
    assert.deepStrictEqual(armed, { answer: null, frame: null }, 'no lane ran, not even the promo');

    // Near the viewport → the ladder runs and ends at the promo
    await call(({ page }) => window.scrollTo(0, page.host().offsetTop - window.innerHeight - 100));
    await t.waitFor(async () => assert.strictEqual(await call(({ page }) => page.frame()?.className), 'omega-vert-promo'), { timeout: SPAWN_TIMEOUT });
  });

  test('Verts Module > the terminal promo lane > renders a real sandboxed iframe carrying the whole promo document, with no network', async (t) => {
    const { call, requests } = await vertPage();
    await renderPromo(call, { size: 'leaderboard' });
    const { frame } = await look(call);

    const { srcdoc, style, ...attributes } = frame.attributes;
    assert.deepStrictEqual(attributes, {
      class: 'omega-vert-promo', sandbox: verts.PROMO_SANDBOX, frameborder: '0', scrolling: 'no', allowtransparency: 'true', title: 'Sponsored',
    }, 'never a network src');
    assert.ok(!verts.PROMO_SANDBOX.includes('allow-same-origin'), 'a srcdoc frame never gets this origin');
    assert.ok(verts.IFRAME_SANDBOX.includes('allow-same-origin'), 'the house lane keeps its set');
    assert.strictEqual(await call(({ page }) => page.host().style.maxHeight), '90px', 'the host is capped like a real unit');

    const width = await call(({ page }) => page.host().clientWidth);
    assert.strictEqual(srcdoc, verts.buildPromoDocument(90, '', 'https://brand.test', 'leaderboard', width, 'test'), 'messages aimed at the host origin');
    // The promo link is the ONLY url in the document: nothing loads
    const href = verts.promoHref('leaderboard', 'test').replace(/&/g, '&amp;');
    assert.deepStrictEqual(srcdoc.match(/(?:src|href)="(https?:[^"]*)"/g), [`href="${href}"`]);
    assert.ok(srcdoc.includes('target="_blank" rel="noopener noreferrer sponsored"'), 'the served unit link contract');
    await t.waitFor(async () => assert.ok((await look(call)).heard > 0, 'the frame has loaded and spoken'), { timeout: SPAWN_TIMEOUT });
    assert.deepStrictEqual(requests(), []);
  });

  test('Verts Module > the terminal promo lane > a narrow tall host reaches the document as width, so the promo stacks', async () => {
    const { call } = await vertPage({ html: '<div id="host" style="width: 200px"></div>' });
    await renderPromo(call, { size: 'skyscraper' });
    assert.ok((await look(call)).frame.srcdoc.includes('flex-direction: column;'));
  });

  test('Verts Module > the terminal promo lane > sizes the frame from its own report, clamped to the preset, and ignores every other window', async (t) => {
    const { call, page } = await vertPage({ routes: { 'https://other.example.com/': says(dimensions(40)) } });
    await renderPromo(call, { size: 'rectangle' });
    const height = async () => (await look(call)).frame.height;
    const speak = (value) => page.frames().at(1).evaluate((message) => parent.postMessage(message, '*'), dimensions(value));

    await t.waitFor(async () => assert.notStrictEqual(await height(), '250px', 'the card is shorter than the size it was mounted at'), { timeout: SPAWN_TIMEOUT });
    await speak(120);
    await t.waitFor(async () => assert.strictEqual(await height(), '120px', 'an in-range report resizes'), { timeout: SPAWN_TIMEOUT });
    await speak(9000);
    await t.waitFor(async () => assert.strictEqual(await height(), '250px', 'an oversized report clamps to the preset'), { timeout: SPAWN_TIMEOUT });

    const { heard } = await look(call);
    await call((loaded, message) => {
      window.postMessage(message, '*');
      document.body.append(Object.assign(document.createElement('iframe'), { src: 'https://other.example.com/' }));
    }, dimensions(40));
    await t.waitFor(async () => assert.strictEqual((await look(call)).heard, heard + 2), { timeout: SPAWN_TIMEOUT });
    assert.strictEqual(await height(), '250px', 'neither the page itself nor another frame sizes it');
  });

  test('Verts Module > the terminal promo lane > a click opens the tagged site, reaches onClick and fires the host-side event, and a destroyed unit is inert', async (t) => {
    const { call, page, requests } = await vertPage({ routes: { [PROMO_SITE]: { body: 'OMEGA' } } });
    await call(({ omega, page: helpers }) => { window.events = helpers.callsOf(omega.analytics, 'event'); });
    await renderPromo(call, { size: 'rectangle' });
    const clicks = async () => (await look(call)).calls.filter(([name]) => name === 'click');

    await page.frames().at(1).click('#omega-vert');
    await t.waitFor(async () => assert.deepStrictEqual(await clicks(), [['click', { id: verts.PROMO_ID }]]), { timeout: SPAWN_TIMEOUT });
    await t.waitFor(() => assert.strictEqual(requests(PROMO_SITE).length, 1), { timeout: SPAWN_TIMEOUT });
    assert.deepStrictEqual(requests(PROMO_SITE)[0].query, {
      utm_source: 'test', utm_medium: 'omega-vert', utm_campaign: 'omega-promo', utm_content: 'rectangle',
    }, 'the source is the HOST brand id, not the host page');
    assert.deepStrictEqual(await call(() => window.events), [['vert_click', {
      vert_id: verts.PROMO_ID,
      vert_lane: 'promo',
      vert_campaign: 'omega-promo',
      vert_slot: 'rectangle',
      vert_source: 'brand.test',
    }]], 'exactly one event per click');

    const { heard } = await look(call);
    await call(() => window.unit.destroy());
    await page.frames().at(1).evaluate((message) => parent.postMessage(message, '*'), { type: verts.MESSAGE_CLICK, id: verts.PROMO_ID });
    await t.waitFor(async () => assert.strictEqual((await look(call)).heard, heard + 1), { timeout: SPAWN_TIMEOUT });
    assert.strictEqual((await clicks()).length, 1);
  });

  test('Verts Module > the terminal promo lane > an unsized unit gets the minimum promo height, and un-hides a host a failed lane left behind', async () => {
    const { call } = await vertPage({ html: '<div id="host" style="display: none; max-height: 600px"></div>' });
    const styles = (options) => call(({ omega, page }, given) => {
      omega.verts.renderPromo(page.host(), given);
      const { display, maxHeight } = page.host().style;
      return { display, maxHeight, height: page.frame().height };
    }, options);

    assert.deepStrictEqual(await styles({}), { display: '', maxHeight: '', height: '90px' }, 'an unsized host stays uncapped');
    assert.deepStrictEqual(await styles({ size: 'rectangle' }), { display: '', maxHeight: '250px', height: '250px' }, 'a sized one is recapped to its own size');
  });

  test('Verts Module > click tracking + utm > a brand with no id falls back to the host page hostname', async () => {
    const { call } = await vertPage();
    const srcdoc = await call(({ omega, page }) => {
      // The boot fills a default brand id, so it is taken off the instance after
      omega.config.brand = { name: 'No Id' };
      omega.verts.renderPromo(page.host(), { size: 'rectangle' });
      return page.frame().srcdoc;
    });
    assert.strictEqual(promoLink(srcdoc).searchParams.get('utm_source'), 'brand.test');
  });

  // The moments a unit recovers at: the network, or the tab, coming back.
  test('Verts Module > house unit: host-owned lifecycle > recover reloads only a stale, filled unit, past staleAfter since its last load', async (t) => {
    const { call, clock } = await vertPage({ serve: says(dimensions(100)) });
    await renderHouse(call, { fillTimeout: LONG, staleAfter: 600000 });
    await t.waitFor(async () => assert.strictEqual((await look(call)).filled, true), { timeout: SPAWN_TIMEOUT });
    await clock.pause();
    await call(({ page }) => { window.reloads = page.callsOf(window.unit, 'reload'); });
    // The network comes back twice in one turn: a reload leaves the unit unfilled, so the second finds nothing to recover
    const recovered = () => call(() => {
      const stale = window.unit.isStale();
      window.dispatchEvent(new Event('online'));
      window.dispatchEvent(new Event('online'));
      return { stale, reloads: window.reloads.length };
    });

    await clock.advance(540000);
    assert.deepStrictEqual(await recovered(), { stale: false, reloads: 0 });
    await clock.advance(120000);
    assert.deepStrictEqual(await recovered(), { stale: true, reloads: 1 });
  });

  test('Verts Module > house unit: host-owned lifecycle > rotation reloads on the configured interval and stops on destroy', async () => {
    const { call, clock } = await vertPage();
    await clock.pause();
    await renderHouse(call, { fillTimeout: 3600000, rotateInterval: 60000 });
    await call(({ page }) => { window.reloads = page.callsOf(window.unit, 'reload'); });
    const reloads = () => call(() => window.reloads);

    await clock.advance(150000);
    assert.deepStrictEqual(await reloads(), [['rotate'], ['rotate']], 'each interval rotates once');
    await call(() => window.unit.destroy());
    await clock.advance(300000);
    assert.strictEqual((await reloads()).length, 2, 'destroy stops rotation');
  });

  test('Verts Module > house unit: host-owned lifecycle > reload re-arms the fill timer with a fresh cache-busted URL', async (t) => {
    let answer = says(dimensions(100));
    const { call, clock } = await vertPage({ serve: () => answer });
    await renderHouse(call, { fillTimeout: LONG });
    await t.waitFor(async () => assert.strictEqual((await look(call)).filled, true), { timeout: SPAWN_TIMEOUT });
    const { frame: first } = await look(call);

    answer = NO_FILL;
    await clock.pause();
    await clock.advance(1000);
    await call(() => window.unit.reload('stale'));
    const { frame: second, filled } = await look(call);
    assert.strictEqual(filled, false, 'reload resets fill state');
    assert.notStrictEqual(second.src, first.src, 'fresh serve URL');

    // The re-armed fill timer tears down an unanswered reload
    await clock.advance(LONG - 5000);
    assert.strictEqual((await look(call)).destroyed, false);
    await clock.advance(10000);
    assert.strictEqual((await look(call)).destroyed, true);
  });

  // The slot read must resolve the schema's *Slot keys
  // (advertising.providers.adsense.displaySlot etc.), not a slots.* subobject
  test('Verts Module > adsense slot wiring > _buildIns wires data-ad-slot from each schema *Slot key, and omits it when none is configured', async () => {
    const { call } = await vertPage();
    const slots = (adsense) => call(({ omega, verts: engine }, given) => Object.fromEntries(
      Object.entries(engine.ADSENSE_FORMATS).map(([type, format]) => [type, omega.verts._buildIns(given, type, format, {}).getAttribute('data-ad-slot')]),
    ), { client: 'ca-pub-test', ...adsense });

    assert.deepStrictEqual(await slots({
      displaySlot: '1111111111', inArticleSlot: '2222222222', inFeedSlot: '3333333333', multiplexSlot: '4444444444',
    }), { display: '1111111111', 'in-article': '2222222222', 'in-feed': '3333333333', multiplex: '4444444444' });
    assert.deepStrictEqual(await slots({}), { display: null, 'in-article': null, 'in-feed': null, multiplex: null });
  });
});
