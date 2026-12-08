const assert = require('node:assert/strict');
const { describe, test, before, after } = require('@omega.js/devkit/test');
require('./setup.js');
const { getOmega, TEST_CONFIG, createOmega, clearStorage, disposeOmega } = require('./helpers.js');

const beforeEachHook = clearStorage;

// Config with an in-house source + the RESOLVED company section (#677: the
// brand types `company: { id }` and the loader fills the rest)
const ADS_CONFIG = {
  ...TEST_CONFIG,
  company: { id: 'parentco', name: 'ParentCo', url: 'https://parentco.example.com', images: {}, cloud: { config: { projectId: 'parentco-prod' } } },
  advertising: {
    providers: {
      inhouse: { source: 'https://verts.example.com/' },
    },
    fallback: 'inhouse',
    tags: ['music', 'audio-tools'],
  },
};

// A minimal host element the module can mount into (the shared setup's
// createElement mock supplies the iframe side)
function makeHost() {
  const styles = {};
  return {
    children: [],
    styles,
    appendChild(child) { this.children.push(child); },
    replaceChildren(...nodes) { this.children = nodes; },
    querySelector: () => null,
    style: {
      setProperty: (key, value) => { styles[key] = value; },
      removeProperty: (key) => { delete styles[key]; },
    },
  };
}

let vertsModule;

describe('verts', () => {
  before(() => createOmega());
  after(() => disposeOmega());

  {
    let beforeHookRun;
    const beforeHook = () => (beforeHookRun ||= Promise.resolve().then(() => (async () => {
      vertsModule = await import('../src/modules/verts.js');
      await getOmega().initialize(ADS_CONFIG);
    })()));

    test('Verts Module > module surface > should hang off the instance as verts', async () => {
      await beforeHook();
      await beforeEachHook();
      const verts = getOmega().verts;
      assert.strictEqual(typeof verts.render, 'function');
      assert.strictEqual(typeof verts.renderHouse, 'function');
      assert.strictEqual(typeof verts.resolveSource, 'function');
    });

    test('Verts Module > size + clamp helpers > resolveSizePx resolves presets from the one table', async () => {
      await beforeHook();
      await beforeEachHook();
      assert.strictEqual(vertsModule.resolveSizePx('banner'), 150);
      assert.strictEqual(vertsModule.resolveSizePx('leaderboard'), 90);
      assert.strictEqual(vertsModule.resolveSizePx('rectangle'), 250);
      assert.strictEqual(vertsModule.resolveSizePx('large-rectangle'), 600);
      assert.strictEqual(vertsModule.resolveSizePx('skyscraper'), 600);
    });

    test('Verts Module > size + clamp helpers > resolveSizePx accepts raw px and rejects junk', async () => {
      await beforeHook();
      await beforeEachHook();
      assert.strictEqual(vertsModule.resolveSizePx('300'), 300);
      assert.strictEqual(vertsModule.resolveSizePx(''), null);
      assert.strictEqual(vertsModule.resolveSizePx('huge'), null);
      assert.strictEqual(vertsModule.resolveSizePx('-5'), null);
    });

    test('Verts Module > size + clamp helpers > clampHeight clamps to the unit max and the global ceiling', async () => {
      await beforeHook();
      await beforeEachHook();
      assert.strictEqual(vertsModule.clampHeight(120, 250), 120);
      assert.strictEqual(vertsModule.clampHeight(9000, 250), 250);
      assert.strictEqual(vertsModule.clampHeight(99999, null), 1200);
      assert.strictEqual(vertsModule.clampHeight('nope', 250), null);
      assert.strictEqual(vertsModule.clampHeight(0, 250), null);
    });

    test('Verts Module > source resolution > full URL passes through with trailing slashes stripped', async () => {
      await beforeHook();
      await beforeEachHook();
      assert.strictEqual(getOmega().verts.resolveSource(), 'https://verts.example.com');
      assert.strictEqual(getOmega().verts.resolveSource('https://other.example.com///'), 'https://other.example.com');
    });

    test('Verts Module > source resolution > \'self\' resolves through the brand api-URL derivation', async () => {
      await beforeHook();
      await beforeEachHook();
      const url = getOmega().verts.resolveSource('self');
      assert.strictEqual(url, getOmega().getApiUrl());
      assert.ok(url.includes('api.'));
    });

    test('Verts Module > source resolution > \'company\' resolves the RESOLVED company url through the api derivation', async () => {
      await beforeHook();
      await beforeEachHook();
      assert.strictEqual(getOmega().verts.resolveSource('company'), 'https://api.parentco.example.com');
    });

    test('Verts Module > source resolution > \'company\' on a default Pages host resolves the company project\'s functions address', async () => {
      await beforeHook();
      await beforeEachHook();
      const saved = getOmega().config.company;
      getOmega().config.company = { ...saved, url: 'https://parentco.github.io/parentco-web' };
      try {
        assert.strictEqual(getOmega().verts.resolveSource('company'), 'https://us-central1-parentco-prod.cloudfunctions.net/omega_api');
      } finally {
        getOmega().config.company = saved;
      }
    });

    test('Verts Module > source resolution > \'company\' with no resolved company url resolves null', async () => {
      await beforeHook();
      await beforeEachHook();
      const saved = getOmega().config.company;
      getOmega().config.company = undefined;
      assert.strictEqual(getOmega().verts.resolveSource('company'), null);
      getOmega().config.company = saved;
    });

    test('Verts Module > source resolution > unconfigured/unknown sources resolve null', async () => {
      await beforeHook();
      await beforeEachHook();
      const saved = getOmega().config.advertising;
      getOmega().config.advertising = undefined;
      assert.strictEqual(getOmega().verts.resolveSource(), null);
      getOmega().config.advertising = saved;
      assert.strictEqual(getOmega().verts.resolveSource('sideways'), null);
    });

    test('Verts Module > the ladder (render) > type \'house\' mounts the fallback lane directly', async () => {
      await beforeHook();
      await beforeEachHook();
      const $host = makeHost();
      const result = await getOmega().verts.render($host, { type: 'house', fillTimeout: 60000 });
      assert.strictEqual(result.lane, 'house');
      result.unit.destroy();
    });

    test('Verts Module > the ladder (render) > no provider configured + fallback: inhouse → the house lane fills in', async () => {
      await beforeHook();
      await beforeEachHook();
      const $host = makeHost();
      const result = await getOmega().verts.render($host, { type: 'display', fillTimeout: 60000 });
      assert.strictEqual(result.lane, 'house');
      result.unit.destroy();
    });

    test('Verts Module > the ladder (render) > no provider + no fallback → the terminal promo lane', async () => {
      await beforeHook();
      await beforeEachHook();
      const saved = getOmega().config.advertising;
      getOmega().config.advertising = { providers: {} };
      const $host = makeHost();
      const order = [];
      const result = await getOmega().verts.render($host, {
        type: 'display',
        onNoFill: () => { order.push('no-fill'); },
        onPromo: () => { order.push('promo'); },
      });
      assert.strictEqual(result.lane, 'promo');
      assert.deepStrictEqual(order, ['no-fill', 'promo'], 'no-fill still reports first, nothing was sold');
      result.unit.destroy();
      getOmega().config.advertising = saved;
    });

    // #527 — the adsense block has ONE switch, the client id: a configured
    // client means this surface renders units off it, full stop. The split
    // gates (`units`, a provider-level `enabled`) are gone, so a config still
    // carrying them is an undeclared key that changes nothing — the lane runs.
    test('Verts Module > the ladder (render) > a configured client id runs the provider lane — no second gate switches it off', async () => {
      await beforeHook();
      await beforeEachHook();
      const verts = getOmega().verts;
      const saved = getOmega().config.advertising;
      const savedScript = verts._adsenseScript;
      getOmega().config.advertising = {
        providers: {
          adsense: { client: 'ca-pub-1234567890', displaySlot: '1111111111', units: false, enabled: false },
          inhouse: { source: 'https://verts.example.com/' },
        },
        fallback: 'inhouse',
      };
      // The one thing a unit test cannot do for real: fetch Google's tag.
      verts._adsenseScript = Promise.resolve({ script: {}, cached: true });

      const $host = makeHost();
      const result = await verts.render($host, { type: 'display', fillTimeout: 10 });

      assert.strictEqual($host.children.some(($child) => String($child.className || '').includes('adsbygoogle')), true, 'the ad unit is built for every site that names a client id');
      // Nothing fills a mock <ins>, so the ladder still falls through — the
      // proof here is that it went THROUGH the provider lane to get there.
      assert.strictEqual(result.lane, 'house');

      result.unit.destroy();
      verts._adsenseScript = savedScript;
      getOmega().config.advertising = saved;
    });

    test('Verts Module > the ladder (render) > unknown types skip the provider lane and ride the ladder', async () => {
      await beforeHook();
      await beforeEachHook();
      const $host = makeHost();
      const result = await getOmega().verts.render($host, { type: 'sideways', fillTimeout: 60000 });
      assert.strictEqual(result.lane, 'house');
      result.unit.destroy();
    });

    {
        function mountUnit(options = {}) {
          const $host = makeHost();
          const result = getOmega().verts.renderHouse($host, {
            source: 'https://verts.example.com',
            size: 'rectangle',
            fillTimeout: 60000,
            ...options,
          });
          return { $host, unit: result.unit };
        }

        test('Verts Module > house unit — message validation > mounts a sandboxed iframe pointed at /omega/verts/serve', async () => {
          await beforeHook();
          await beforeEachHook();
          const { $host, unit } = mountUnit({ vertId: 'vert123', tags: ['dev'] });
          assert.strictEqual($host.children.length, 1);
          assert.ok(unit.$iframe.src.startsWith('https://verts.example.com/omega/verts/serve?'));
          assert.ok(unit.$iframe.src.includes('tags=dev'));
          assert.ok(unit.$iframe.src.includes('vertId=vert123'));
          assert.ok(unit.$iframe.src.includes('height=250'));
          assert.strictEqual($host.styles['max-height'], '250px');
          unit.destroy();
        });

        test('Verts Module > house unit — message validation > the serve URL carries the host width so the document can stack or tighten', async () => {
          await beforeHook();
          await beforeEachHook();
          const $host = makeHost();
          $host.clientWidth = 344;
          const result = getOmega().verts.renderHouse($host, {
            source: 'https://verts.example.com',
            size: 'rectangle',
            fillTimeout: 60000,
          });
          assert.ok(result.unit.$iframe.src.includes('width=344'));
          result.unit.destroy();
        });

        test('Verts Module > house unit — message validation > tags default to advertising.tags when not overridden', async () => {
          await beforeHook();
          await beforeEachHook();
          const { unit } = mountUnit();
          assert.ok(unit.$iframe.src.includes(encodeURIComponent('music,audio-tools')));
          unit.destroy();
        });

        test('Verts Module > house unit — message validation > ignores messages from the wrong origin', async () => {
          await beforeHook();
          await beforeEachHook();
          const { unit } = mountUnit();
          unit.handleMessage({
            origin: 'https://evil.example.com',
            data: { type: 'omega-vert:set-dimensions', height: 300 },
          });
          assert.strictEqual(unit.filled, false);
          assert.strictEqual(unit.$iframe.style.height, undefined);
          unit.destroy();
        });

        test('Verts Module > house unit — message validation > accepts dimensions from the source origin and clamps to the size preset', async () => {
          await beforeHook();
          await beforeEachHook();
          const { unit } = mountUnit();
          unit.handleMessage({
            origin: 'https://verts.example.com',
            data: { type: 'omega-vert:set-dimensions', height: 9000 },
          });
          assert.strictEqual(unit.filled, true);
          assert.strictEqual(unit.$iframe.style.height, '250px');
          unit.destroy();
        });

        test('Verts Module > house unit — message validation > ignores unusable heights and unknown message types', async () => {
          await beforeHook();
          await beforeEachHook();
          const { unit } = mountUnit();
          unit.handleMessage({ origin: 'https://verts.example.com', data: { type: 'omega-vert:set-dimensions', height: 'NaN' } });
          unit.handleMessage({ origin: 'https://verts.example.com', data: { type: 'omega-vert:self-destruct' } });
          assert.strictEqual(unit.filled, false);
          unit.destroy();
        });

        test('Verts Module > house unit — message validation > forwards click messages to the onClick callback', async () => {
          await beforeHook();
          await beforeEachHook();
          let clicked = null;
          const { unit } = mountUnit({ onClick: (detail) => { clicked = detail; } });
          unit.handleMessage({ origin: 'https://verts.example.com', data: { type: 'omega-vert:click', id: 'vert123' } });
          assert.deepStrictEqual(clicked, { id: 'vert123' });
          unit.destroy();
        });
    }

    test('Verts Module > house unit — no fill > emits onNoFill and hands the host to the promo when no dimensions arrive within the fill timeout', async () => {
      await beforeHook();
      await beforeEachHook();
      const $host = makeHost();
      let noFill = false;
      const { unit } = getOmega().verts.renderHouse($host, {
        source: 'https://verts.example.com',
        size: 'rectangle',
        fillTimeout: 30,
        onNoFill: () => { noFill = true; },
      });

      await new Promise((resolve) => setTimeout(resolve, 80));
      assert.strictEqual(noFill, true);
      assert.strictEqual(unit.destroyed, true);
      assert.strictEqual($host.styles.display, undefined, 'the host stays visible');
      const $promo = $host.children[$host.children.length - 1];
      assert.strictEqual($promo.className, 'omega-vert-promo');
      assert.strictEqual($promo.tag, 'iframe');
      assert.strictEqual($promo.style.height, '250px', 'the promo fills the reserved size');
    });

    test('Verts Module > house unit — no fill > a filled unit never no-fill collapses', async () => {
      await beforeHook();
      await beforeEachHook();
      const $host = makeHost();
      let noFill = false;
      const { unit } = getOmega().verts.renderHouse($host, {
        source: 'https://verts.example.com',
        fillTimeout: 30,
        onNoFill: () => { noFill = true; },
      });
      unit.handleMessage({ origin: 'https://verts.example.com', data: { type: 'omega-vert:set-dimensions', height: 100 } });

      await new Promise((resolve) => setTimeout(resolve, 80));
      assert.strictEqual(noFill, false);
      assert.strictEqual(unit.destroyed, false);
      unit.destroy();
    });

    test('Verts Module > house unit — no fill > renderHouse with no resolvable source goes straight to the promo', async () => {
      await beforeHook();
      await beforeEachHook();
      const saved = getOmega().config.advertising;
      getOmega().config.advertising = {};
      const $host = makeHost();
      let noFill = false;
      const result = getOmega().verts.renderHouse($host, { onNoFill: () => { noFill = true; } });
      assert.strictEqual(result.lane, 'promo');
      assert.strictEqual(noFill, true);
      assert.strictEqual($host.children[0].className, 'omega-vert-promo');
      getOmega().config.advertising = saved;
    });

    {
        function makeAdElement(attributes = {}) {
          const $el = makeHost();
          $el.getAttribute = (name) => attributes[name] ?? null;
          return $el;
        }

        test('Verts Module > element binding (data-omega-vert) > parseElementOptions reads the data-omega-vert vocabulary', async () => {
          await beforeHook();
          await beforeEachHook();
          const $el = makeAdElement({
            'data-omega-vert': 'house',
            'data-omega-vert-size': 'banner',
            'data-omega-vert-id': 'promo1',
            'data-omega-vert-tags': ' dev, news ,',
          });
          assert.deepStrictEqual(getOmega().verts.parseElementOptions($el), {
            type: 'house',
            size: 'banner',
            vertId: 'promo1',
            theme: '',
            tags: ['dev', 'news'],
          });
        });

        test('Verts Module > element binding (data-omega-vert) > parseElementOptions defaults a bare element to a display unit', async () => {
          await beforeHook();
          await beforeEachHook();
          assert.deepStrictEqual(getOmega().verts.parseElementOptions(makeAdElement()), {
            type: 'display',
            size: '',
            vertId: '',
            theme: '',
            tags: [],
          });
        });

        test('Verts Module > element binding (data-omega-vert) > a unit follows the PAGE theme, and a host pin beats it', async () => {
          await beforeHook();
          await beforeEachHook();
          const verts = getOmega().verts;
          document.documentElement.setAttribute('data-bs-theme', 'dark');

          assert.strictEqual(verts.pageTheme(), 'dark');
          assert.strictEqual(verts.parseElementOptions(makeAdElement()).theme, 'dark', 'the page theme reaches the frame');
          assert.strictEqual(verts.parseElementOptions(makeAdElement({ 'data-omega-vert-theme': 'light' })).theme, 'light', 'a host that pins its own theme keeps it');

          document.documentElement.removeAttribute('data-bs-theme');
          assert.strictEqual(verts.pageTheme(), '', 'nothing stamped leaves the frame on the OS branch');
        });

        test('Verts Module > element binding (data-omega-vert) > the page theme rides BOTH lanes: the house serve URL and the promo document', async () => {
          await beforeHook();
          await beforeEachHook();
          document.documentElement.setAttribute('data-bs-theme', 'dark');

          const $house = makeAdElement({ 'data-omega-vert': 'house' });
          const house = await getOmega().verts.mount($house, { fillTimeout: 60000 });
          assert.strictEqual(house.lane, 'house');
          assert.ok(house.unit.$iframe.src.includes('theme=dark'), 'the serve URL carries the page theme');
          house.unit.destroy();

          const saved = getOmega().config.advertising;
          getOmega().config.advertising = {}; // no source → the terminal promo lane
          const $promo = makeAdElement({ 'data-omega-vert': 'display' });
          const promo = await getOmega().verts.mount($promo, {});
          assert.strictEqual(promo.lane, 'promo');
          assert.ok(promo.unit.$iframe.srcdoc.includes('<html lang="en" data-theme="dark">'), 'the promo document is stamped dark');

          getOmega().config.advertising = saved;
          promo.unit.destroy();
          document.documentElement.removeAttribute('data-bs-theme');
        });

        test('Verts Module > element binding (data-omega-vert) > a page theme FLIP re-stamps live promo frames, and leaves a pinned host alone', async () => {
          await beforeHook();
          await beforeEachHook();
          // node has no DOM observer — this stub is the browser's callback wiring
          const observers = [];
          const savedObserver = global.MutationObserver;
          global.MutationObserver = class {
            constructor(callback) { this.callback = callback; observers.push(this); }
            observe(target, options) { this.target = target; this.options = options; }
            disconnect() {}
          };
          const saved = getOmega().config.advertising;
          getOmega().config.advertising = {}; // no source → the terminal promo lane

          document.documentElement.setAttribute('data-bs-theme', 'light');
          const $free = makeAdElement({ 'data-omega-vert': 'display' });
          const $pinned = makeAdElement({ 'data-omega-vert': 'display', 'data-omega-vert-theme': 'light' });
          const free = await getOmega().verts.mount($free, {});
          const pinned = await getOmega().verts.mount($pinned, {});
          assert.ok(free.unit.$iframe.srcdoc.includes('data-theme="light"'));

          // the user flips the page to dark
          document.documentElement.setAttribute('data-bs-theme', 'dark');
          observers.forEach((observer) => observer.callback([]));

          assert.ok(free.unit.$iframe.srcdoc.includes('<html lang="en" data-theme="dark">'), 'the live frame re-stamps, no network');
          assert.ok(pinned.unit.$iframe.srcdoc.includes('<html lang="en" data-theme="light">'), 'the pinned frame is untouched');
          assert.strictEqual(observers[0].options.attributeFilter[0], 'data-bs-theme', 'one attribute is watched');

          free.unit.destroy();
          pinned.unit.destroy();
          getOmega().config.advertising = saved;
          document.documentElement.removeAttribute('data-bs-theme');
          global.MutationObserver = savedObserver;
        });

        test('Verts Module > element binding (data-omega-vert) > mount arms immediately without IntersectionObserver, attributes drive the ladder, and it is idempotent', async () => {
          await beforeHook();
          await beforeEachHook();
          const $el = makeAdElement({
            'data-omega-vert': 'house',
            'data-omega-vert-size': 'banner',
            'data-omega-vert-tags': 'dev',
          });
          const result = await getOmega().verts.mount($el, { fillTimeout: 60000 });
          assert.strictEqual(result.lane, 'house');
          assert.ok(result.unit.$iframe.src.includes('tags=dev'), 'attribute tags ride the serve URL');
          assert.ok(result.unit.$iframe.src.includes('height=150'), 'attribute size resolves the preset');

          // Second mount is a no-op — the element never double-mounts
          assert.strictEqual(await getOmega().verts.mount($el, { fillTimeout: 60000 }), null);
          assert.strictEqual($el.children.length, 1);
          result.unit.destroy();
        });

        test('Verts Module > element binding (data-omega-vert) > mount options win over element attributes', async () => {
          await beforeHook();
          await beforeEachHook();
          const $el = makeAdElement({ 'data-omega-vert': 'house', 'data-omega-vert-id': 'attr-ad' });
          const result = await getOmega().verts.mount($el, { vertId: 'opt-ad', fillTimeout: 60000 });
          assert.ok(result.unit.$iframe.src.includes('vertId=opt-ad'), 'passed option beats the attribute');
          result.unit.destroy();
        });

        test('Verts Module > element binding (data-omega-vert) > bind scans [data-omega-vert] under a root and mounts each once', async () => {
          await beforeHook();
          await beforeEachHook();
          const saved = getOmega().config.advertising;
          getOmega().config.advertising = {}; // no source/fallback → straight to the promo, no timers
          const $a = makeAdElement({ 'data-omega-vert': 'house' });
          const $b = makeAdElement({ 'data-omega-vert': 'display' });
          const root = { querySelectorAll: () => [$a, $b] };

          const mounted = getOmega().verts.bind(root);
          assert.deepStrictEqual(mounted, [$a, $b]);

          // Re-bind mounts nothing new
          assert.deepStrictEqual(getOmega().verts.bind(root), []);

          await new Promise((resolve) => setTimeout(resolve, 5));
          assert.strictEqual($a.children[0].className, 'omega-vert-promo', 'the exhausted ladder rendered the promo');
          getOmega().config.advertising = saved;
        });

        test('Verts Module > element binding (data-omega-vert) > an armed-but-not-intersecting unit runs NOTHING until it nears the viewport', async () => {
          await beforeHook();
          await beforeEachHook();
          const saved = getOmega().config.advertising;
          getOmega().config.advertising = {}; // exhausted ladder → promo the moment it runs

          let observed = null;
          let callback = null;
          global.IntersectionObserver = class {
            constructor(cb) { callback = cb; }
            observe($el) { observed = $el; }
            disconnect() { this.disconnected = true; }
          };

          try {
            const $el = makeAdElement({ 'data-omega-vert': 'house' });
            assert.strictEqual(getOmega().verts.mount($el), null, 'lazy mounts return nothing yet');
            assert.strictEqual(observed, $el, 'the host is observed, not rendered');
            assert.strictEqual($el.children.length, 0, 'no lane ran, not even the promo');

            // Out of view → still nothing
            callback([{ isIntersecting: false }]);
            assert.strictEqual($el.children.length, 0);

            // Near the viewport → the ladder runs and ends at the promo
            callback([{ isIntersecting: true }]);
            await new Promise((resolve) => setTimeout(resolve, 5));
            assert.strictEqual($el.children[0].className, 'omega-vert-promo');
          } finally {
            delete global.IntersectionObserver;
            getOmega().config.advertising = saved;
          }
        });
    }

    {
        // The promo frame is sandboxed without allow-same-origin, so real
        // messages arrive with origin 'null' and are identified by contentWindow
        function speak(unit, data, source) {
          unit.handleMessage({ origin: 'null', source: source || unit.$iframe.contentWindow, data });
        }

        function mountPromo(options = {}) {
          const $host = makeHost();
          const result = getOmega().verts.renderPromo($host, options);
          result.unit.$iframe.contentWindow = { name: 'promo-frame' };
          return { $host, unit: result.unit, result };
        }

        test('Verts Module > the terminal promo lane > a narrow tall host reaches the document as width, so the promo stacks', async () => {
          await beforeHook();
          await beforeEachHook();
          const $host = makeHost();
          $host.clientWidth = 200;
          const result = getOmega().verts.renderPromo($host, { size: 'skyscraper' });

          assert.ok(result.unit.$iframe.srcdoc.includes('flex-direction: column;'), 'the skyscraper promo stacks');
          result.unit.destroy();
        });

        test('Verts Module > the terminal promo lane > renders a real sandboxed iframe carrying the promo document, no network', async () => {
          await beforeHook();
          await beforeEachHook();
          const { $host, unit, result } = mountPromo({ size: 'leaderboard' });

          assert.strictEqual(result.lane, 'promo');
          const $promo = $host.children[0];
          assert.strictEqual($promo, unit.$iframe);
          assert.strictEqual($promo.tag, 'iframe');
          assert.strictEqual($promo.className, 'omega-vert-promo');
          assert.strictEqual($promo.getAttribute('src'), null, 'never a network src');
          assert.strictEqual($promo.getAttribute('title'), 'Sponsored');
          assert.strictEqual($promo.getAttribute('frameborder'), '0');
          assert.strictEqual($promo.getAttribute('scrolling'), 'no');
          assert.strictEqual($promo.getAttribute('allowtransparency'), 'true');
          assert.strictEqual($promo.getAttribute('sandbox'), vertsModule.PROMO_SANDBOX);
          assert.ok(!vertsModule.PROMO_SANDBOX.includes('allow-same-origin'), 'a srcdoc frame never gets this origin');
          assert.ok(vertsModule.IFRAME_SANDBOX.includes('allow-same-origin'), 'the house lane keeps its set');
          assert.strictEqual($promo.style.height, '90px', 'fills the reserved size');
          assert.strictEqual($host.styles['max-height'], '90px', 'the host is capped like a real unit');
          unit.destroy();
        });

        test('Verts Module > the terminal promo lane > the srcdoc document is complete, local, and speaks the unit vocabulary', async () => {
          await beforeHook();
          await beforeEachHook();
          const { unit } = mountPromo({ size: 'rectangle' });
          const doc = unit.$iframe.srcdoc;
          // The destination is the UTM-tagged promo url, escaped for the attribute
          const href = vertsModule.promoHref('rectangle', 'test').replace(/&/g, '&amp;');

          assert.ok(doc.startsWith('<!DOCTYPE html>'), 'a complete document');
          assert.ok(doc.includes('Built with OMEGA'));
          assert.ok(doc.includes('omegajs.dev'));
          assert.ok(doc.includes('<svg'), 'the mark is inline svg');
          assert.ok(doc.includes(`href="${href}"`));
          assert.ok(doc.includes('target="_blank"'));
          assert.ok(doc.includes('rel="noopener noreferrer sponsored"'), 'the served unit link contract');
          assert.ok(doc.includes(vertsModule.MESSAGE_DIMENSIONS), 'reports its height');
          assert.ok(doc.includes(vertsModule.MESSAGE_CLICK), 'forwards clicks');
          assert.ok(doc.includes('window.parent.postMessage'));
          assert.ok(doc.includes(JSON.stringify(global.window.location.origin)), 'messages are aimed at the host origin');

          // The promo link is the ONLY url in the document: nothing loads
          const urls = doc.match(/(?:src|href)="(https?:[^"]*)"/g) || [];
          assert.deepStrictEqual(urls, [`href="${href}"`], 'no external asset, no request');
          unit.destroy();
        });

        test('Verts Module > the terminal promo lane > sizes the frame from an identified dimension message, clamped to the preset', async () => {
          await beforeHook();
          await beforeEachHook();
          const { unit } = mountPromo({ size: 'rectangle' });

          // A report below the preset resizes the frame — proves the handler acts
          // (the mount already set 250px, so the clamp assertion alone could pass
          // against a handler that does nothing)
          speak(unit, { type: vertsModule.MESSAGE_DIMENSIONS, id: vertsModule.PROMO_ID, height: 120 });
          assert.strictEqual(unit.$iframe.style.height, '120px', 'an in-range report resizes');

          speak(unit, { type: vertsModule.MESSAGE_DIMENSIONS, id: vertsModule.PROMO_ID, height: 9000 });
          assert.strictEqual(unit.$iframe.style.height, '250px', 'an oversized report clamps to the preset');
          unit.destroy();
        });

        test('Verts Module > the terminal promo lane > ignores dimension messages from any window that is not its own frame', async () => {
          await beforeHook();
          await beforeEachHook();
          const { unit } = mountPromo({ size: 'rectangle' });

          speak(unit, { type: vertsModule.MESSAGE_DIMENSIONS, height: 120 }, { name: 'other-frame' });
          unit.handleMessage({ origin: 'null', data: { type: vertsModule.MESSAGE_DIMENSIONS, height: 120 } });
          assert.strictEqual(unit.$iframe.style.height, '250px', 'the mount height stands');
          unit.destroy();
        });

        test('Verts Module > the terminal promo lane > forwards the frame click to the host like a served unit does', async () => {
          await beforeHook();
          await beforeEachHook();
          const $host = makeHost();
          let clicked = null;
          const result = getOmega().verts.renderPromo($host, {
            size: 'rectangle',
            onClick: (detail) => { clicked = detail; },
          });
          result.unit.$iframe.contentWindow = { name: 'promo-frame' };

          speak(result.unit, { type: vertsModule.MESSAGE_CLICK, id: vertsModule.PROMO_ID });
          assert.deepStrictEqual(clicked, { id: vertsModule.PROMO_ID });

          // A destroyed unit is inert
          clicked = null;
          result.unit.destroy();
          speak(result.unit, { type: vertsModule.MESSAGE_CLICK, id: vertsModule.PROMO_ID });
          assert.strictEqual(clicked, null);
        });

        test('Verts Module > the terminal promo lane > a short slot drops the pitch line so the copy never overflows', async () => {
          await beforeHook();
          await beforeEachHook();
          const short = vertsModule.buildPromo(90).srcdoc;
          const tall = vertsModule.buildPromo(250).srcdoc;
          assert.ok(!short.includes('full-stack JavaScript framework'));
          assert.ok(short.includes('Built with OMEGA'));
          assert.ok(short.includes('omegajs.dev'));
          assert.ok(tall.includes('full-stack JavaScript framework'));
        });

        test('Verts Module > the terminal promo lane > carries the resolved theme across the frame boundary, literals either way', async () => {
          await beforeHook();
          await beforeEachHook();
          const dark = vertsModule.buildPromo(250, 'dark').srcdoc;
          const unthemed = vertsModule.buildPromo(250).srcdoc;

          assert.ok(dark.includes('<html lang="en" data-theme="dark">'));
          assert.ok(unthemed.includes('<html lang="en">'), 'no theme follows the OS');
          assert.ok(unthemed.includes('prefers-color-scheme: dark'));
          assert.ok(!dark.includes('var(--omega-surface'), 'page tokens do not cross the boundary');
          assert.ok(dark.includes('#16181d'), 'literal colours only');
        });

        test('Verts Module > the terminal promo lane > an unsized unit gets the minimum promo height', async () => {
          await beforeHook();
          await beforeEachHook();
          const { unit, $host } = mountPromo({});
          assert.strictEqual(unit.$iframe.style.height, '90px');
          assert.strictEqual($host.styles['max-height'], undefined, 'an unsized host stays uncapped');
          unit.destroy();
        });

        test('Verts Module > the terminal promo lane > the promo document IS the shared renderer, fed the house promo data', async () => {
          await beforeHook();
          await beforeEachHook();
          const { renderVertDocument, OMEGA_ACCENT } = await import('../src/modules/vert-document.js');

          const promo = vertsModule.buildPromoDocument(250, 'dark', 'https://host.example', '', 0, 'test');
          const direct = renderVertDocument({
            id: vertsModule.PROMO_ID,
            href: vertsModule.promoHref('', 'test'),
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

        test('Verts Module > the terminal promo lane > wears the media-row look: thumb, copy, hairline, label + cta, content-sized', async () => {
          await beforeHook();
          await beforeEachHook();
          const doc = vertsModule.buildPromo(250).srcdoc;

          assert.ok(doc.includes('class="omega-vert-row"'), 'the media row');
          assert.ok(doc.includes('class="omega-vert-thumb"'), 'thumbnail slot');
          assert.ok(doc.includes('class="omega-vert-rule"'), 'the hairline');
          assert.ok(doc.includes('class="omega-vert-foot"'), 'the bottom row');
          assert.ok(doc.includes('<span class="omega-vert-label">Sponsored</span>'), 'the muted sponsored label');
          assert.ok(doc.includes('<span class="omega-vert-button">Visit omegajs.dev</span>'), 'the accent cta button');
          assert.ok(doc.includes('#4f46e5'), 'the promo passes the omega indigo accent');
          assert.ok(!/height: \d+px/.test(doc.replace(/height: 32px|height: 56px|height: 1px/g, '')), 'content-sized: no reserved height is baked into the card');
        });

        test('Verts Module > the terminal promo lane > un-hides a host a failed lane left behind and recaps it to its own size', async () => {
          await beforeHook();
          await beforeEachHook();
          const $host = makeHost();
          $host.style.setProperty('display', 'none');
          $host.style.setProperty('max-height', '600px');

          const result = getOmega().verts.renderPromo($host, { size: 'rectangle' });
          assert.strictEqual($host.styles.display, undefined);
          assert.strictEqual($host.styles['max-height'], '250px');
          result.unit.destroy();
        });
    }

    test('Verts Module > house unit — host-owned lifecycle > isStale reflects staleAfter against the last (re)load', async () => {
      await beforeHook();
      await beforeEachHook();
      const $host = makeHost();
      const { unit } = getOmega().verts.renderHouse($host, {
        source: 'https://verts.example.com',
        fillTimeout: 60000,
        staleAfter: 1000 * 60 * 10,
      });

      const now = Date.now();
      unit.lastLoadedAt = now - 1000 * 60 * 11;
      assert.strictEqual(unit.isStale(now), true);
      unit.lastLoadedAt = now - 1000 * 60 * 9;
      assert.strictEqual(unit.isStale(now), false);
      unit.destroy();
    });

    test('Verts Module > house unit — host-owned lifecycle > recover reloads only a stale, filled unit', async () => {
      await beforeHook();
      await beforeEachHook();
      const $host = makeHost();
      const { unit } = getOmega().verts.renderHouse($host, {
        source: 'https://verts.example.com',
        fillTimeout: 60000,
      });
      let reloads = 0;
      unit.reload = () => { reloads += 1; };

      // Not filled yet → no recovery reload
      unit.lastLoadedAt = 0;
      unit.recover();
      assert.strictEqual(reloads, 0);

      // Filled + stale → reload
      unit.filled = true;
      unit.recover();
      assert.strictEqual(reloads, 1);

      // Filled + fresh → no reload
      unit.lastLoadedAt = Date.now();
      unit.recover();
      assert.strictEqual(reloads, 1);
      unit.destroy();
    });

    test('Verts Module > house unit — host-owned lifecycle > rotation reloads on the configured interval and stops on destroy', async () => {
      await beforeHook();
      await beforeEachHook();
      const $host = makeHost();
      const { unit } = getOmega().verts.renderHouse($host, {
        source: 'https://verts.example.com',
        fillTimeout: 60000,
        rotateInterval: 25,
      });
      let reloads = 0;
      unit.reload = () => { reloads += 1; };

      // Poll for two ticks under a generous ceiling: a loaded machine delays
      // the timer, and the promise is that it fires, not how fast
      for (const deadline = Date.now() + 2000; reloads < 2 && Date.now() < deadline;) await new Promise((resolve) => setTimeout(resolve, 5));
      assert.ok(reloads >= 2, `rotation never reached two ticks (${reloads})`);

      unit.destroy();
      const after = reloads;
      await new Promise((resolve) => setTimeout(resolve, 60));
      assert.strictEqual(reloads, after, 'destroy stops rotation');
    });

    test('Verts Module > house unit — host-owned lifecycle > reload re-arms the fill timer with a fresh cache-busted URL', async () => {
      await beforeHook();
      await beforeEachHook();
      const $host = makeHost();
      const { unit } = getOmega().verts.renderHouse($host, {
        source: 'https://verts.example.com',
        fillTimeout: 60000,
      });
      unit.filled = true;
      const firstSrc = unit.$iframe.src;

      await new Promise((resolve) => setTimeout(resolve, 5));
      unit.fillTimeout = 30;
      unit.reload('stale');
      assert.strictEqual(unit.filled, false, 'reload resets fill state');
      assert.notStrictEqual(unit.$iframe.src, firstSrc, 'fresh serve URL');

      // The re-armed fill timer tears down an unanswered reload
      await new Promise((resolve) => setTimeout(resolve, 80));
      assert.strictEqual(unit.destroyed, true);
    });

    // #44 — auto-UTM on the destination + host-side click analytics (no forward page)
    {
        // The real analytics instance, wrapped: every call is recorded AND passed
        // through to the module's own event() (no stand-in implementation).
        function recordAnalytics(run) {
          const analytics = getOmega().analytics;
          const original = analytics.event;
          const calls = [];

          analytics.event = function (name, params) {
            calls.push({ name, params });
            return original.call(this, name, params);
          };

          try {
            run();
          } finally {
            analytics.event = original;
          }

          return calls;
        }

        function promoHrefOf(html) {
          const match = html.match(/<a class="omega-vert" id="omega-vert" href="([^"]*)"/);
          return new URL(match[1].replace(/&amp;/g, '&'));
        }

        test('Verts Module > click tracking + utm > tags the promo destination with the vert utm set, slot as utm_content', async () => {
          await beforeHook();
          await beforeEachHook();
          const href = promoHrefOf(vertsModule.buildPromo(90, '', 'leaderboard', 0, 'test').srcdoc);

          assert.strictEqual(href.origin + href.pathname, 'https://omegajs.dev/');
          assert.strictEqual(href.searchParams.get('utm_source'), 'test', 'the host brand id');
          assert.strictEqual(href.searchParams.get('utm_medium'), 'omega-vert');
          assert.strictEqual(href.searchParams.get('utm_campaign'), 'omega-promo');
          assert.strictEqual(href.searchParams.get('utm_content'), 'leaderboard');
          assert.strictEqual([...href.searchParams.keys()].length, 4, 'only the utm set rides along');
        });

        test('Verts Module > click tracking + utm > an unsized promo slot carries no utm_content', async () => {
          await beforeHook();
          await beforeEachHook();
          const href = promoHrefOf(vertsModule.buildPromo(250).srcdoc);

          assert.strictEqual(href.searchParams.get('utm_content'), null);
          assert.strictEqual(href.searchParams.get('utm_medium'), 'omega-vert');
        });

        test('Verts Module > click tracking + utm > a mounted promo tags utm_source with the HOST brand id, not the host page', async () => {
          await beforeHook();
          await beforeEachHook();
          const $host = makeHost();
          const result = getOmega().verts.renderPromo($host, { size: 'rectangle' });
          const href = promoHrefOf(result.unit.$iframe.srcdoc);

          assert.strictEqual(href.searchParams.get('utm_source'), 'test', 'the config brand.id');
          result.unit.destroy();
        });

        test('Verts Module > click tracking + utm > a brand with no id falls back to the host page hostname', async () => {
          await beforeHook();
          await beforeEachHook();
          const saved = getOmega().config.brand;
          getOmega().config.brand = { name: 'No Id' };

          const $host = makeHost();
          const result = getOmega().verts.renderPromo($host, { size: 'rectangle' });
          const href = promoHrefOf(result.unit.$iframe.srcdoc);

          assert.strictEqual(href.searchParams.get('utm_source'), 'localhost', 'the parent host fallback');
          result.unit.destroy();
          getOmega().config.brand = saved;
        });

        test('Verts Module > click tracking + utm > the house serve URL carries the brand id, so the redirect route tags the same source', async () => {
          await beforeHook();
          await beforeEachHook();
          const $host = makeHost();
          const { unit } = getOmega().verts.renderHouse($host, {
            source: 'https://verts.example.com',
            fillTimeout: 60000,
          });

          const serve = new URL(unit.$iframe.src);
          assert.strictEqual(serve.searchParams.get('brand'), 'test', 'the config brand.id');
          unit.destroy();
        });

        test('Verts Module > click tracking + utm > a brand with no id sends no brand param, so the backend falls back to the parent host', async () => {
          await beforeHook();
          await beforeEachHook();
          const saved = getOmega().config.brand;
          getOmega().config.brand = { name: 'No Id' };

          const $host = makeHost();
          const { unit } = getOmega().verts.renderHouse($host, {
            source: 'https://verts.example.com',
            fillTimeout: 60000,
          });

          assert.strictEqual(new URL(unit.$iframe.src).searchParams.get('brand'), null);
          unit.destroy();
          getOmega().config.brand = saved;
        });

        test('Verts Module > click tracking + utm > the promo click message fires the host-side analytics event', async () => {
          await beforeHook();
          await beforeEachHook();
          const $host = makeHost();
          const result = getOmega().verts.renderPromo($host, { size: 'rectangle' });
          result.unit.$iframe.contentWindow = { name: 'promo-frame' };

          const calls = recordAnalytics(() => {
            result.unit.handleMessage({
              origin: 'null',
              source: result.unit.$iframe.contentWindow,
              data: { type: vertsModule.MESSAGE_CLICK, id: vertsModule.PROMO_ID },
            });
          });

          assert.strictEqual(calls.length, 1, 'exactly one event per click');
          assert.strictEqual(calls[0].name, 'vert_click');
          assert.deepStrictEqual(calls[0].params, {
            vert_id: vertsModule.PROMO_ID,
            vert_lane: 'promo',
            vert_campaign: 'omega-promo',
            vert_slot: 'rectangle',
            vert_source: 'localhost',
          });

          result.unit.destroy();
        });

        test('Verts Module > click tracking + utm > the house click message fires the host-side analytics event', async () => {
          await beforeHook();
          await beforeEachHook();
          const $host = makeHost();
          const { unit } = getOmega().verts.renderHouse($host, {
            source: 'https://verts.example.com',
            size: 'banner',
            fillTimeout: 60000,
          });

          const calls = recordAnalytics(() => {
            unit.handleMessage({ origin: 'https://verts.example.com', data: { type: vertsModule.MESSAGE_CLICK, id: 'vert123' } });
          });

          assert.strictEqual(calls.length, 1, 'exactly one event per click');
          assert.strictEqual(calls[0].name, 'vert_click');
          assert.deepStrictEqual(calls[0].params, {
            vert_id: 'vert123',
            vert_lane: 'house',
            vert_campaign: 'vert123',
            vert_slot: 'banner',
            vert_source: 'localhost',
          });

          unit.destroy();
        });

        test('Verts Module > click tracking + utm > a message that is not a click fires nothing', async () => {
          await beforeHook();
          await beforeEachHook();
          const $host = makeHost();
          const { unit } = getOmega().verts.renderHouse($host, {
            source: 'https://verts.example.com',
            size: 'banner',
            fillTimeout: 60000,
          });

          const calls = recordAnalytics(() => {
            unit.handleMessage({ origin: 'https://verts.example.com', data: { type: vertsModule.MESSAGE_DIMENSIONS, height: 120 } });
            unit.handleMessage({ origin: 'https://evil.example', data: { type: vertsModule.MESSAGE_CLICK, id: 'vert123' } });
          });

          assert.strictEqual(calls.length, 0);
          unit.destroy();
        });
    }

    // #150 — the slot read must resolve the schema's *Slot keys
    // (advertising.providers.adsense.displaySlot etc.), not a slots.* subobject
    test('Verts Module > adsense slot wiring > _buildIns wires data-ad-slot from each schema *Slot key', async () => {
      await beforeHook();
      await beforeEachHook();
      const verts = getOmega().verts;
      const adsense = {
        client: 'ca-pub-test',
        displaySlot: '1111111111',
        inArticleSlot: '2222222222',
        inFeedSlot: '3333333333',
        multiplexSlot: '4444444444',
      };
      const expected = {
        display: '1111111111',
        'in-article': '2222222222',
        'in-feed': '3333333333',
        multiplex: '4444444444',
      };
      for (const [type, slot] of Object.entries(expected)) {
        const format = vertsModule.ADSENSE_FORMATS[type];
        const $ins = verts._buildIns(adsense, type, format, {});
        assert.strictEqual($ins.getAttribute('data-ad-slot'), slot, `${type} slot`);
      }
    });

    test('Verts Module > adsense slot wiring > _buildIns omits data-ad-slot when the slot is not configured', async () => {
      await beforeHook();
      await beforeEachHook();
      const format = vertsModule.ADSENSE_FORMATS.display;
      const $ins = getOmega().verts._buildIns({ client: 'ca-pub-test' }, 'display', format, {});
      assert.strictEqual($ins.getAttribute('data-ad-slot'), null);
    });
  }
});
