const assert = require('node:assert/strict');
const { describe, test, before, after } = require('@omega.js/devkit/test');
require('../lib/setup.js');
const { createOmega, clearStorage, disposeOmega } = require('../lib/helpers.js');

const beforeEachHook = clearStorage;

let doc;
let verts;

/**
 * Run the frame document's own inline script against a stub frame environment
 * (node carries no DOM) and return every postMessage the frame made.
 * @param {string} html - a rendered vert document
 * @param {object} box - { rootHeight, cardHeight } the frame measures
 * @returns {Array<{ message: object, origin: string }>} posted messages
 */
function runFrameScript(html, box) {
  const source = html.slice(html.indexOf('<script>') + '<script>'.length, html.indexOf('</script>'));
  const posted = [];
  const listeners = {};

  const card = {
    getBoundingClientRect: () => ({ height: box.cardHeight }),
    addEventListener: () => {},
  };
  const frameDocument = {
    documentElement: { scrollHeight: box.rootHeight, scrollWidth: 300 },
    getElementById: (id) => (id === 'omega-vert' ? card : null),
  };
  const frameWindow = {
    parent: { postMessage: (message, origin) => posted.push({ message, origin }) },
    addEventListener: (name, handler) => { listeners[name] = handler; },
    ResizeObserver: null,
  };

  new Function('window', 'document', source)(frameWindow, frameDocument);
  listeners.load();

  return posted;
}

describe('vert-document', () => {
  before(() => createOmega());
  after(() => disposeOmega());

  {
    let beforeHookRun;
    const beforeHook = () => (beforeHookRun ||= Promise.resolve().then(() => (async () => {
      doc = await import('../../src/modules/vert-document.js');
      // the px table lives with the host module — the ceiling is read, never copied
      verts = await import('../../src/modules/verts.js');
    })()));

    test('Vert Document Renderer > the document shell > renders a complete, self-contained, noindex document', async () => {
      await beforeHook();
      await beforeEachHook();
      const html = doc.renderVertDocument({ title: 'A Vert', href: 'https://verts.example/r?id=a' });

      assert.ok(html.startsWith('<!DOCTYPE html>'));
      assert.ok(html.includes('<title>Sponsored</title>'));
      assert.ok(html.includes('<meta name="robots" content="noindex, nofollow">'));
      assert.ok(html.includes('html, body { background: transparent; }'), 'the frame stays transparent');
      assert.ok(!html.includes('<script src') && !html.includes('<link'), 'no external request');
      assert.ok(!html.includes('setInterval') && !html.includes('setTimeout'), 'no self-refresh, the host owns the lifecycle');
    });

    test('Vert Document Renderer > the document shell > paints NOTHING outside the card: transparent root, a themed canvas in every branch', async () => {
      await beforeHook();
      await beforeEachHook();
      // Only the card may paint. The canvas underneath it is what the browser
      // falls back to when it rasterizes the frame without that transparency
      // (first paint, a re-raster on scroll or zoom) — untold, it is light-mode
      // WHITE, which is the corner-notch and bottom-sliver bug in dark mode
      for (const options of [{}, { theme: 'light' }, { theme: 'dark' }]) {
        const html = doc.renderVertDocument({ title: 'A Vert', ...options });
        const label = options.theme || 'os';

        assert.ok(html.includes('html, body { background: transparent; }'), `${label}: the root paints nothing`);

        const rules = html.match(/[^{}]+\{[^{}]*\}/g) || [];
        for (const rule of rules) {
          const [selector, body] = rule.split('{');
          if (!/(^|[\s,])(html|body|:root)\b/.test(selector)) {
            continue;
          }
          const background = body.match(/background(?:-color)?:([^;]+);/);
          assert.ok(!background || background[1].trim() === 'transparent', `${label}: a root rule sets ${background && background[1].trim()}`);
        }
      }

      const sheet = doc.renderVertDocument({ title: 'A Vert' });
      assert.ok(sheet.includes('color-scheme: light dark;'), 'the OS-following branch tells the canvas both modes');
      assert.ok(/:root\[data-theme="light"\] \{\s*color-scheme: light;/.test(sheet), 'a light-pinned frame gets a light canvas');
      assert.ok(/:root\[data-theme="dark"\] \{\s*color-scheme: dark;/.test(sheet), 'a dark-pinned frame gets a dark canvas');
    });

    test('Vert Document Renderer > the document shell > speaks the fixed postMessage vocabulary at the given target origin', async () => {
      await beforeHook();
      await beforeEachHook();
      const html = doc.renderVertDocument({ id: 'a1', targetOrigin: 'https://site.example' });

      assert.ok(html.includes(doc.MESSAGE_DIMENSIONS), 'reports dimensions');
      assert.ok(html.includes(doc.MESSAGE_CLICK), 'forwards clicks');
      assert.ok(html.includes('window.addEventListener(\'load\', reportDimensions)'), 'reports on load');
      assert.ok(html.includes('new ResizeObserver(reportDimensions)'), 'and on resize');
      assert.ok(html.includes('var TARGET_ORIGIN = "https://site.example";'));
      assert.ok(html.includes('var VERT_ID = "a1";'));
    });

    test('Vert Document Renderer > the document shell > falls back to a wildcard target origin when the parent is unknown', async () => {
      await beforeHook();
      await beforeEachHook();
      assert.ok(doc.renderVertDocument({}).includes('var TARGET_ORIGIN = "*";'));
    });

    test('Vert Document Renderer > the document shell > reports the CARD box, so a frame sized to the slot preset still shrinks', async () => {
      await beforeHook();
      await beforeEachHook();
      // The frame arrives at the preset (250) and the card is content-sized
      // (126): the root element can never measure shorter than the frame, so a
      // documentElement report would pin the host at the preset forever
      const html = doc.renderVertDocument({ id: 'a1', height: 250, targetOrigin: 'https://site.example' });
      const posted = runFrameScript(html, { rootHeight: 250, cardHeight: 126 });

      assert.ok(posted.length >= 1, 'the load handler reported');
      assert.strictEqual(posted[0].message.type, doc.MESSAGE_DIMENSIONS);
      assert.strictEqual(posted[0].message.height, 126, 'the card box IS the reported height');
      assert.strictEqual(posted[0].origin, 'https://site.example');
    });

    test('Vert Document Renderer > the document shell > rounds a fractional card box UP, never cropping the last pixel row', async () => {
      await beforeHook();
      await beforeEachHook();
      const html = doc.renderVertDocument({ height: 250 });
      const posted = runFrameScript(html, { rootHeight: 250, cardHeight: 125.4 });

      assert.strictEqual(posted[0].message.height, 126);
    });

    test('Vert Document Renderer > the document shell > carries the theme as literal colour pairs, both modes either way', async () => {
      await beforeHook();
      await beforeEachHook();
      const dark = doc.renderVertDocument({ theme: 'dark' });
      const unthemed = doc.renderVertDocument({});

      assert.ok(dark.includes('<html lang="en" data-theme="dark">'));
      assert.ok(unthemed.includes('<html lang="en">'), 'no theme follows the OS');
      assert.ok(unthemed.includes('prefers-color-scheme: dark'));
      assert.ok(!dark.includes('var(--omega-surface'), 'page tokens never cross the frame boundary');
    });

    test('Vert Document Renderer > the media row > lays out thumb, copy, hairline, label, and cta', async () => {
      await beforeHook();
      await beforeEachHook();
      const html = doc.renderVertDocument({
        title: 'Rakuten',
        description: 'Cash back at 3,500 stores.',
        button: 'Join Rakuten and Get $10',
        label: 'Sponsored by Rakuten',
        imageUrl: 'https://cdn.example/thumb.png',
      });

      assert.ok(html.includes('class="omega-vert-row"'));
      assert.ok(html.includes('<span class="omega-vert-title">Rakuten</span>'));
      assert.ok(html.includes('<span class="omega-vert-description">Cash back at 3,500 stores.</span>'));
      assert.ok(html.includes('class="omega-vert-rule"'));
      assert.ok(html.includes('<span class="omega-vert-label">Sponsored by Rakuten</span>'));
      assert.ok(html.includes('<span class="omega-vert-button">Join Rakuten and Get $10</span>'));
      assert.ok(html.includes('-webkit-line-clamp'), 'the description clamps so the card stays compact');
    });

    test('Vert Document Renderer > the media row > labels a vert with no label of its own plainly Sponsored', async () => {
      await beforeHook();
      await beforeEachHook();
      assert.ok(doc.renderVertDocument({ title: 'A' }).includes('<span class="omega-vert-label">Sponsored</span>'));
    });

    test('Vert Document Renderer > the media row > renders an http image as the thumbnail, and nothing when there is none', async () => {
      await beforeHook();
      await beforeEachHook();
      const withImage = doc.renderVertDocument({ imageUrl: 'https://cdn.example/a.png' });
      const without = doc.renderVertDocument({ title: 'No image' });

      assert.ok(withImage.includes('<img class="omega-vert-image" src="https://cdn.example/a.png" alt="">'));
      assert.ok(withImage.includes('<span class="omega-vert-thumb">'));
      assert.ok(!without.includes('<span class="omega-vert-thumb">'), 'the copy starts at the left edge');
      assert.ok(!without.includes('<img'));
    });

    test('Vert Document Renderer > the media row > takes trusted markup for the promo thumbnail slot only', async () => {
      await beforeHook();
      await beforeEachHook();
      const html = doc.renderVertDocument({ imageMarkup: '<svg class="omega-vert-image"></svg>' });

      assert.ok(html.includes('<span class="omega-vert-thumb"><svg class="omega-vert-image"></svg></span>'));
    });

    test('Vert Document Renderer > the media row > is content-sized: the slot height is never baked into the card', async () => {
      await beforeHook();
      await beforeEachHook();
      const html = doc.renderVertDocument({ title: 'A', height: 250, width: 300 });

      assert.ok(!html.includes('height: 250px'), 'the reserved height is a ceiling the host applies, not a card height');
      assert.ok(html.includes('max-width: 300px;'), 'the reported width still bounds the card');
    });

    test('Vert Document Renderer > the media row > tightens the row in a short or narrow slot instead of wrapping tall', async () => {
      await beforeHook();
      await beforeEachHook();
      const short = doc.renderVertDocument({ title: 'A', description: 'A pitch line.', height: 90 });
      const narrow = doc.renderVertDocument({ title: 'A', description: 'A pitch line.', width: 320, height: 250 });
      const roomy = doc.renderVertDocument({ title: 'A', description: 'A pitch line.', height: 250 });

      assert.ok(!short.includes('A pitch line.'), 'a leaderboard-height slot drops the description');
      assert.ok(short.includes('height: 32px'), 'and shrinks the thumbnail box');
      assert.ok(!narrow.includes('A pitch line.'), 'a narrow slot tightens the same way');
      assert.ok(roomy.includes('A pitch line.'));
      assert.ok(roomy.includes('height: 56px'));
    });

    test('Vert Document Renderer > the media row > budgets the compact card UNDER the leaderboard ceiling, so nothing crops', async () => {
      await beforeHook();
      await beforeEachHook();
      // The leaderboard preset is the shortest slot in the px table, so the
      // compact card must fit inside it: the ceiling clamp would otherwise eat
      // the card's bottom border. Every term below is read back out of the
      // rendered sheet, so a spacing edit that busts the budget fails here.
      const html = doc.renderVertDocument({ title: 'A vert', button: 'Go', height: 90 });
      const px = (selector, property) => {
        const block = html.match(new RegExp(`\\${selector} \\{[^}]*\\}`))[0];
        return parseFloat(block.match(new RegExp(`${property}: (-?[\\d.]+)px`))[1]);
      };

      const cardPadding = px('.omega-vert', 'padding') * 2;
      const cardBorder = 2;
      const row = Math.max(px('.omega-vert-thumb', 'height'), 13 * 1.3);
      const rule = px('.omega-vert-rule', 'margin') * 2 + 1;
      const foot = px('.omega-vert-button', 'padding') * 2 + 12 * 1.2;
      const budget = cardPadding + cardBorder + row + rule + foot;

      assert.ok(budget <= verts.SIZE_PRESETS.leaderboard, `compact card budget ${budget}px fits the ${verts.SIZE_PRESETS.leaderboard}px leaderboard`);
    });

    test('Vert Document Renderer > the media row > stacks a skyscraper-shaped slot vertically', async () => {
      await beforeHook();
      await beforeEachHook();
      const sky = doc.renderVertDocument({ title: 'A', width: 200, height: 600 });

      assert.ok(sky.includes('flex-direction: column;'), 'the row becomes a stack');
    });

    test('Vert Document Renderer > click destination utm > tags a bare destination with the full vert utm set', async () => {
      await beforeHook();
      await beforeEachHook();
      const tagged = new URL(doc.applyVertUtm('https://omegajs.dev', {
        source: 'site.example',
        medium: doc.UTM_MEDIUM,
        campaign: doc.UTM_CAMPAIGN_PROMO,
        content: 'banner',
      }));

      assert.strictEqual(tagged.origin + tagged.pathname, 'https://omegajs.dev/');
      assert.strictEqual(tagged.searchParams.get('utm_source'), 'site.example');
      assert.strictEqual(tagged.searchParams.get('utm_medium'), 'omega-vert');
      assert.strictEqual(tagged.searchParams.get('utm_campaign'), 'omega-promo');
      assert.strictEqual(tagged.searchParams.get('utm_content'), 'banner');
      assert.strictEqual([...tagged.searchParams.keys()].length, 4, 'only the utm set is added');
    });

    test('Vert Document Renderer > click destination utm > leaves the advertiser own tagging untouched and never double-appends', async () => {
      await beforeHook();
      await beforeEachHook();
      const href = 'https://shop.example/p?ref=house&utm_source=partner&utm_campaign=spring';
      const tagged = new URL(doc.applyVertUtm(href, {
        source: 'site.example',
        medium: doc.UTM_MEDIUM,
        campaign: 'vert-a',
      }));

      assert.strictEqual(tagged.searchParams.get('ref'), 'house', 'existing params survive');
      assert.strictEqual(tagged.searchParams.get('utm_source'), 'partner', 'the advertiser source wins');
      assert.strictEqual(tagged.searchParams.get('utm_campaign'), 'spring', 'the advertiser campaign wins');
      assert.strictEqual(tagged.searchParams.getAll('utm_source').length, 1, 'no double-append');
      assert.strictEqual(tagged.searchParams.get('utm_medium'), 'omega-vert', 'the missing key is filled');
    });

    test('Vert Document Renderer > click destination utm > skips empty params and returns anything unusable untouched', async () => {
      await beforeHook();
      await beforeEachHook();
      const noSource = new URL(doc.applyVertUtm('https://shop.example/p', { medium: doc.UTM_MEDIUM, campaign: 'vert-a' }));

      assert.strictEqual(noSource.searchParams.get('utm_source'), null, 'an unknown host adds no source');
      assert.strictEqual(noSource.searchParams.get('utm_medium'), 'omega-vert');

      assert.strictEqual(doc.applyVertUtm('not a url', { medium: doc.UTM_MEDIUM }), 'not a url');
      assert.strictEqual(doc.applyVertUtm('mailto:a@b.example', { medium: doc.UTM_MEDIUM }), 'mailto:a@b.example');
      assert.strictEqual(doc.applyVertUtm('', { medium: doc.UTM_MEDIUM }), '');
    });

    test('Vert Document Renderer > accent + escaping > defaults to the neutral ink accent and takes an accent pair', async () => {
      await beforeHook();
      await beforeEachHook();
      const plain = doc.renderVertDocument({ title: 'A' });
      const indigo = doc.renderVertDocument({ title: 'A', accent: doc.OMEGA_ACCENT });

      assert.ok(plain.includes(`--omega-vert-accent: ${doc.DEFAULT_ACCENT.light};`));
      assert.ok(plain.includes(`--omega-vert-accent-text: ${doc.DEFAULT_ACCENT.lightText};`));
      assert.ok(indigo.includes('--omega-vert-accent: #4f46e5;'));
      assert.ok(indigo.includes('--omega-vert-accent: #8b85f5;'), 'the dark half of the pair');
    });

    test('Vert Document Renderer > accent + escaping > escapes every field that comes from vert data', async () => {
      await beforeHook();
      await beforeEachHook();
      const html = doc.renderVertDocument({
        title: '<script>alert("xss")</script>',
        description: '"><img src=x onerror=alert(1)>',
        button: '"><b>',
        label: '<i>',
        imageUrl: 'https://cdn.example/a.png"><script>',
        href: 'https://verts.example/r?a=1&b=2"><script>',
      });

      assert.ok(!html.includes('<script>alert'), 'no injected script tag');
      assert.ok(html.includes('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;'));
      assert.ok(html.includes('&quot;&gt;&lt;img src=x onerror=alert(1)&gt;'));
      assert.ok(html.includes('&quot;&gt;&lt;b&gt;'));
      assert.ok(html.includes('&lt;i&gt;'));
      assert.ok(html.includes('src="https://cdn.example/a.png&quot;&gt;&lt;script&gt;"'));
      assert.ok(html.includes('href="https://verts.example/r?a=1&amp;b=2&quot;&gt;&lt;script&gt;"'));
    });
  }
});
