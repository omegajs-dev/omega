const { describe, test, before, after, expect } = require('@omega.js/devkit/test');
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
      expect(typeof verts.render === 'function').toBeTruthy();
      expect(typeof verts.renderHouse === 'function').toBeTruthy();
      expect(typeof verts.resolveSource === 'function').toBeTruthy();
    });

    test('Verts Module > size + clamp helpers > resolveSizePx resolves presets from the one table', async () => {
      await beforeHook();
      await beforeEachHook();
      expect(vertsModule.resolveSizePx('banner')).toBe(150);
      expect(vertsModule.resolveSizePx('leaderboard')).toBe(90);
      expect(vertsModule.resolveSizePx('rectangle')).toBe(250);
      expect(vertsModule.resolveSizePx('large-rectangle')).toBe(600);
      expect(vertsModule.resolveSizePx('skyscraper')).toBe(600);
    });

    test('Verts Module > size + clamp helpers > resolveSizePx accepts raw px and rejects junk', async () => {
      await beforeHook();
      await beforeEachHook();
      expect(vertsModule.resolveSizePx('300')).toBe(300);
      expect(vertsModule.resolveSizePx('')).toBe(null);
      expect(vertsModule.resolveSizePx('huge')).toBe(null);
      expect(vertsModule.resolveSizePx('-5')).toBe(null);
    });

    test('Verts Module > size + clamp helpers > clampHeight clamps to the unit max and the global ceiling', async () => {
      await beforeHook();
      await beforeEachHook();
      expect(vertsModule.clampHeight(120, 250)).toBe(120);
      expect(vertsModule.clampHeight(9000, 250)).toBe(250);
      expect(vertsModule.clampHeight(99999, null)).toBe(1200);
      expect(vertsModule.clampHeight('nope', 250)).toBe(null);
      expect(vertsModule.clampHeight(0, 250)).toBe(null);
    });

    test('Verts Module > source resolution > full URL passes through with trailing slashes stripped', async () => {
      await beforeHook();
      await beforeEachHook();
      expect(getOmega().verts.resolveSource()).toBe('https://verts.example.com');
      expect(getOmega().verts.resolveSource('https://other.example.com///')).toBe('https://other.example.com');
    });

    test('Verts Module > source resolution > \'self\' resolves through the brand api-URL derivation', async () => {
      await beforeHook();
      await beforeEachHook();
      const url = getOmega().verts.resolveSource('self');
      expect(url).toBe(getOmega().getApiUrl());
      expect(url.includes('api.')).toBeTruthy();
    });

    test('Verts Module > source resolution > \'company\' resolves the RESOLVED company url through the api derivation', async () => {
      await beforeHook();
      await beforeEachHook();
      expect(getOmega().verts.resolveSource('company')).toBe('https://api.parentco.example.com');
    });

    test('Verts Module > source resolution > \'company\' on a default Pages host resolves the company project\'s functions address', async () => {
      await beforeHook();
      await beforeEachHook();
      const saved = getOmega().config.company;
      getOmega().config.company = { ...saved, url: 'https://parentco.github.io/parentco-web' };
      try {
        expect(getOmega().verts.resolveSource('company')).toBe('https://us-central1-parentco-prod.cloudfunctions.net/omega_api');
      } finally {
        getOmega().config.company = saved;
      }
    });

    test('Verts Module > source resolution > \'company\' with no resolved company url resolves null', async () => {
      await beforeHook();
      await beforeEachHook();
      const saved = getOmega().config.company;
      getOmega().config.company = undefined;
      expect(getOmega().verts.resolveSource('company')).toBe(null);
      getOmega().config.company = saved;
    });

    test('Verts Module > source resolution > unconfigured/unknown sources resolve null', async () => {
      await beforeHook();
      await beforeEachHook();
      const saved = getOmega().config.advertising;
      getOmega().config.advertising = undefined;
      expect(getOmega().verts.resolveSource()).toBe(null);
      getOmega().config.advertising = saved;
      expect(getOmega().verts.resolveSource('sideways')).toBe(null);
    });

    test('Verts Module > the ladder (render) > type \'house\' mounts the fallback lane directly', async () => {
      await beforeHook();
      await beforeEachHook();
      const $host = makeHost();
      const result = await getOmega().verts.render($host, { type: 'house', fillTimeout: 60000 });
      expect(result.lane).toBe('house');
      result.unit.destroy();
    });

    test('Verts Module > the ladder (render) > no provider configured + fallback: inhouse → the house lane fills in', async () => {
      await beforeHook();
      await beforeEachHook();
      const $host = makeHost();
      const result = await getOmega().verts.render($host, { type: 'display', fillTimeout: 60000 });
      expect(result.lane).toBe('house');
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
      expect(result.lane).toBe('promo');
      expect(order, 'no-fill still reports first, nothing was sold').toStrictEqual(['no-fill', 'promo']);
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

      expect($host.children.some(($child) => String($child.className || '').includes('adsbygoogle')), 'the ad unit is built for every site that names a client id').toBe(true);
      // Nothing fills a mock <ins>, so the ladder still falls through — the
      // proof here is that it went THROUGH the provider lane to get there.
      expect(result.lane).toBe('house');

      result.unit.destroy();
      verts._adsenseScript = savedScript;
      getOmega().config.advertising = saved;
    });

    test('Verts Module > the ladder (render) > unknown types skip the provider lane and ride the ladder', async () => {
      await beforeHook();
      await beforeEachHook();
      const $host = makeHost();
      const result = await getOmega().verts.render($host, { type: 'sideways', fillTimeout: 60000 });
      expect(result.lane).toBe('house');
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
          expect($host.children.length).toBe(1);
          expect(unit.$iframe.src.startsWith('https://verts.example.com/omega/verts/serve?')).toBeTruthy();
          expect(unit.$iframe.src.includes('tags=dev')).toBeTruthy();
          expect(unit.$iframe.src.includes('vertId=vert123')).toBeTruthy();
          expect(unit.$iframe.src.includes('height=250')).toBeTruthy();
          expect($host.styles['max-height']).toBe('250px');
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
          expect(result.unit.$iframe.src.includes('width=344')).toBeTruthy();
          result.unit.destroy();
        });

        test('Verts Module > house unit — message validation > tags default to advertising.tags when not overridden', async () => {
          await beforeHook();
          await beforeEachHook();
          const { unit } = mountUnit();
          expect(unit.$iframe.src.includes(encodeURIComponent('music,audio-tools'))).toBeTruthy();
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
          expect(unit.filled).toBe(false);
          expect(unit.$iframe.style.height).toBe(undefined);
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
          expect(unit.filled).toBe(true);
          expect(unit.$iframe.style.height).toBe('250px');
          unit.destroy();
        });

        test('Verts Module > house unit — message validation > ignores unusable heights and unknown message types', async () => {
          await beforeHook();
          await beforeEachHook();
          const { unit } = mountUnit();
          unit.handleMessage({ origin: 'https://verts.example.com', data: { type: 'omega-vert:set-dimensions', height: 'NaN' } });
          unit.handleMessage({ origin: 'https://verts.example.com', data: { type: 'omega-vert:self-destruct' } });
          expect(unit.filled).toBe(false);
          unit.destroy();
        });

        test('Verts Module > house unit — message validation > forwards click messages to the onClick callback', async () => {
          await beforeHook();
          await beforeEachHook();
          let clicked = null;
          const { unit } = mountUnit({ onClick: (detail) => { clicked = detail; } });
          unit.handleMessage({ origin: 'https://verts.example.com', data: { type: 'omega-vert:click', id: 'vert123' } });
          expect(clicked).toStrictEqual({ id: 'vert123' });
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
      expect(noFill).toBe(true);
      expect(unit.destroyed).toBe(true);
      expect($host.styles.display, 'the host stays visible').toBe(undefined);
      const $promo = $host.children[$host.children.length - 1];
      expect($promo.className).toBe('omega-vert-promo');
      expect($promo.tag).toBe('iframe');
      expect($promo.style.height, 'the promo fills the reserved size').toBe('250px');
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
      expect(noFill).toBe(false);
      expect(unit.destroyed).toBe(false);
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
      expect(result.lane).toBe('promo');
      expect(noFill).toBe(true);
      expect($host.children[0].className).toBe('omega-vert-promo');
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
          expect(getOmega().verts.parseElementOptions($el)).toStrictEqual({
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
          expect(getOmega().verts.parseElementOptions(makeAdElement())).toStrictEqual({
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

          expect(verts.pageTheme()).toBe('dark');
          expect(verts.parseElementOptions(makeAdElement()).theme, 'the page theme reaches the frame').toBe('dark');
          expect(verts.parseElementOptions(makeAdElement({ 'data-omega-vert-theme': 'light' })).theme, 'a host that pins its own theme keeps it').toBe('light');

          document.documentElement.removeAttribute('data-bs-theme');
          expect(verts.pageTheme(), 'nothing stamped leaves the frame on the OS branch').toBe('');
        });

        test('Verts Module > element binding (data-omega-vert) > the page theme rides BOTH lanes: the house serve URL and the promo document', async () => {
          await beforeHook();
          await beforeEachHook();
          document.documentElement.setAttribute('data-bs-theme', 'dark');

          const $house = makeAdElement({ 'data-omega-vert': 'house' });
          const house = await getOmega().verts.mount($house, { fillTimeout: 60000 });
          expect(house.lane).toBe('house');
          expect(house.unit.$iframe.src.includes('theme=dark'), 'the serve URL carries the page theme').toBeTruthy();
          house.unit.destroy();

          const saved = getOmega().config.advertising;
          getOmega().config.advertising = {}; // no source → the terminal promo lane
          const $promo = makeAdElement({ 'data-omega-vert': 'display' });
          const promo = await getOmega().verts.mount($promo, {});
          expect(promo.lane).toBe('promo');
          expect(promo.unit.$iframe.srcdoc.includes('<html lang="en" data-theme="dark">'), 'the promo document is stamped dark').toBeTruthy();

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
          expect(free.unit.$iframe.srcdoc.includes('data-theme="light"')).toBeTruthy();

          // the user flips the page to dark
          document.documentElement.setAttribute('data-bs-theme', 'dark');
          observers.forEach((observer) => observer.callback([]));

          expect(free.unit.$iframe.srcdoc.includes('<html lang="en" data-theme="dark">'), 'the live frame re-stamps, no network').toBeTruthy();
          expect(pinned.unit.$iframe.srcdoc.includes('<html lang="en" data-theme="light">'), 'the pinned frame is untouched').toBeTruthy();
          expect(observers[0].options.attributeFilter[0], 'one attribute is watched').toBe('data-bs-theme');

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
          expect(result.lane).toBe('house');
          expect(result.unit.$iframe.src.includes('tags=dev'), 'attribute tags ride the serve URL').toBeTruthy();
          expect(result.unit.$iframe.src.includes('height=150'), 'attribute size resolves the preset').toBeTruthy();

          // Second mount is a no-op — the element never double-mounts
          expect(await getOmega().verts.mount($el, { fillTimeout: 60000 })).toBe(null);
          expect($el.children.length).toBe(1);
          result.unit.destroy();
        });

        test('Verts Module > element binding (data-omega-vert) > mount options win over element attributes', async () => {
          await beforeHook();
          await beforeEachHook();
          const $el = makeAdElement({ 'data-omega-vert': 'house', 'data-omega-vert-id': 'attr-ad' });
          const result = await getOmega().verts.mount($el, { vertId: 'opt-ad', fillTimeout: 60000 });
          expect(result.unit.$iframe.src.includes('vertId=opt-ad'), 'passed option beats the attribute').toBeTruthy();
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
          expect(mounted).toStrictEqual([$a, $b]);

          // Re-bind mounts nothing new
          expect(getOmega().verts.bind(root)).toStrictEqual([]);

          await new Promise((resolve) => setTimeout(resolve, 5));
          expect($a.children[0].className, 'the exhausted ladder rendered the promo').toBe('omega-vert-promo');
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
            expect(getOmega().verts.mount($el), 'lazy mounts return nothing yet').toBe(null);
            expect(observed, 'the host is observed, not rendered').toBe($el);
            expect($el.children.length, 'no lane ran, not even the promo').toBe(0);

            // Out of view → still nothing
            callback([{ isIntersecting: false }]);
            expect($el.children.length).toBe(0);

            // Near the viewport → the ladder runs and ends at the promo
            callback([{ isIntersecting: true }]);
            await new Promise((resolve) => setTimeout(resolve, 5));
            expect($el.children[0].className).toBe('omega-vert-promo');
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

          expect(result.unit.$iframe.srcdoc.includes('flex-direction: column;'), 'the skyscraper promo stacks').toBeTruthy();
          result.unit.destroy();
        });

        test('Verts Module > the terminal promo lane > renders a real sandboxed iframe carrying the promo document, no network', async () => {
          await beforeHook();
          await beforeEachHook();
          const { $host, unit, result } = mountPromo({ size: 'leaderboard' });

          expect(result.lane).toBe('promo');
          const $promo = $host.children[0];
          expect($promo).toBe(unit.$iframe);
          expect($promo.tag).toBe('iframe');
          expect($promo.className).toBe('omega-vert-promo');
          expect($promo.getAttribute('src'), 'never a network src').toBe(null);
          expect($promo.getAttribute('title')).toBe('Sponsored');
          expect($promo.getAttribute('frameborder')).toBe('0');
          expect($promo.getAttribute('scrolling')).toBe('no');
          expect($promo.getAttribute('allowtransparency')).toBe('true');
          expect($promo.getAttribute('sandbox')).toBe(vertsModule.PROMO_SANDBOX);
          expect(!vertsModule.PROMO_SANDBOX.includes('allow-same-origin'), 'a srcdoc frame never gets this origin').toBeTruthy();
          expect(vertsModule.IFRAME_SANDBOX.includes('allow-same-origin'), 'the house lane keeps its set').toBeTruthy();
          expect($promo.style.height, 'fills the reserved size').toBe('90px');
          expect($host.styles['max-height'], 'the host is capped like a real unit').toBe('90px');
          unit.destroy();
        });

        test('Verts Module > the terminal promo lane > the srcdoc document is complete, local, and speaks the unit vocabulary', async () => {
          await beforeHook();
          await beforeEachHook();
          const { unit } = mountPromo({ size: 'rectangle' });
          const doc = unit.$iframe.srcdoc;
          // The destination is the UTM-tagged promo url, escaped for the attribute
          const href = vertsModule.promoHref('rectangle', 'test').replace(/&/g, '&amp;');

          expect(doc.startsWith('<!DOCTYPE html>'), 'a complete document').toBeTruthy();
          expect(doc.includes('Built with OMEGA')).toBeTruthy();
          expect(doc.includes('omegajs.dev')).toBeTruthy();
          expect(doc.includes('<svg'), 'the mark is inline svg').toBeTruthy();
          expect(doc.includes(`href="${href}"`)).toBeTruthy();
          expect(doc.includes('target="_blank"')).toBeTruthy();
          expect(doc.includes('rel="noopener noreferrer sponsored"'), 'the served unit link contract').toBeTruthy();
          expect(doc.includes(vertsModule.MESSAGE_DIMENSIONS), 'reports its height').toBeTruthy();
          expect(doc.includes(vertsModule.MESSAGE_CLICK), 'forwards clicks').toBeTruthy();
          expect(doc.includes('window.parent.postMessage')).toBeTruthy();
          expect(doc.includes(JSON.stringify(global.window.location.origin)), 'messages are aimed at the host origin').toBeTruthy();

          // The promo link is the ONLY url in the document: nothing loads
          const urls = doc.match(/(?:src|href)="(https?:[^"]*)"/g) || [];
          expect(urls, 'no external asset, no request').toStrictEqual([`href="${href}"`]);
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
          expect(unit.$iframe.style.height, 'an in-range report resizes').toBe('120px');

          speak(unit, { type: vertsModule.MESSAGE_DIMENSIONS, id: vertsModule.PROMO_ID, height: 9000 });
          expect(unit.$iframe.style.height, 'an oversized report clamps to the preset').toBe('250px');
          unit.destroy();
        });

        test('Verts Module > the terminal promo lane > ignores dimension messages from any window that is not its own frame', async () => {
          await beforeHook();
          await beforeEachHook();
          const { unit } = mountPromo({ size: 'rectangle' });

          speak(unit, { type: vertsModule.MESSAGE_DIMENSIONS, height: 120 }, { name: 'other-frame' });
          unit.handleMessage({ origin: 'null', data: { type: vertsModule.MESSAGE_DIMENSIONS, height: 120 } });
          expect(unit.$iframe.style.height, 'the mount height stands').toBe('250px');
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
          expect(clicked).toStrictEqual({ id: vertsModule.PROMO_ID });

          // A destroyed unit is inert
          clicked = null;
          result.unit.destroy();
          speak(result.unit, { type: vertsModule.MESSAGE_CLICK, id: vertsModule.PROMO_ID });
          expect(clicked).toBe(null);
        });

        test('Verts Module > the terminal promo lane > a short slot drops the pitch line so the copy never overflows', async () => {
          await beforeHook();
          await beforeEachHook();
          const short = vertsModule.buildPromo(90).srcdoc;
          const tall = vertsModule.buildPromo(250).srcdoc;
          expect(!short.includes('full-stack JavaScript framework')).toBeTruthy();
          expect(short.includes('Built with OMEGA')).toBeTruthy();
          expect(short.includes('omegajs.dev')).toBeTruthy();
          expect(tall.includes('full-stack JavaScript framework')).toBeTruthy();
        });

        test('Verts Module > the terminal promo lane > carries the resolved theme across the frame boundary, literals either way', async () => {
          await beforeHook();
          await beforeEachHook();
          const dark = vertsModule.buildPromo(250, 'dark').srcdoc;
          const unthemed = vertsModule.buildPromo(250).srcdoc;

          expect(dark.includes('<html lang="en" data-theme="dark">')).toBeTruthy();
          expect(unthemed.includes('<html lang="en">'), 'no theme follows the OS').toBeTruthy();
          expect(unthemed.includes('prefers-color-scheme: dark')).toBeTruthy();
          expect(!dark.includes('var(--omega-surface'), 'page tokens do not cross the boundary').toBeTruthy();
          expect(dark.includes('#16181d'), 'literal colours only').toBeTruthy();
        });

        test('Verts Module > the terminal promo lane > an unsized unit gets the minimum promo height', async () => {
          await beforeHook();
          await beforeEachHook();
          const { unit, $host } = mountPromo({});
          expect(unit.$iframe.style.height).toBe('90px');
          expect($host.styles['max-height'], 'an unsized host stays uncapped').toBe(undefined);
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

          expect(promo, 'the promo takes the same pipeline a served vert takes').toBe(direct);
        });

        test('Verts Module > the terminal promo lane > wears the media-row look: thumb, copy, hairline, label + cta, content-sized', async () => {
          await beforeHook();
          await beforeEachHook();
          const doc = vertsModule.buildPromo(250).srcdoc;

          expect(doc.includes('class="omega-vert-row"'), 'the media row').toBeTruthy();
          expect(doc.includes('class="omega-vert-thumb"'), 'thumbnail slot').toBeTruthy();
          expect(doc.includes('class="omega-vert-rule"'), 'the hairline').toBeTruthy();
          expect(doc.includes('class="omega-vert-foot"'), 'the bottom row').toBeTruthy();
          expect(doc.includes('<span class="omega-vert-label">Sponsored</span>'), 'the muted sponsored label').toBeTruthy();
          expect(doc.includes('<span class="omega-vert-button">Visit omegajs.dev</span>'), 'the accent cta button').toBeTruthy();
          expect(doc.includes('#4f46e5'), 'the promo passes the omega indigo accent').toBeTruthy();
          expect(!/height: \d+px/.test(doc.replace(/height: 32px|height: 56px|height: 1px/g, '')), 'content-sized: no reserved height is baked into the card').toBeTruthy();
        });

        test('Verts Module > the terminal promo lane > un-hides a host a failed lane left behind and recaps it to its own size', async () => {
          await beforeHook();
          await beforeEachHook();
          const $host = makeHost();
          $host.style.setProperty('display', 'none');
          $host.style.setProperty('max-height', '600px');

          const result = getOmega().verts.renderPromo($host, { size: 'rectangle' });
          expect($host.styles.display).toBe(undefined);
          expect($host.styles['max-height']).toBe('250px');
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
      expect(unit.isStale(now)).toBe(true);
      unit.lastLoadedAt = now - 1000 * 60 * 9;
      expect(unit.isStale(now)).toBe(false);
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
      expect(reloads).toBe(0);

      // Filled + stale → reload
      unit.filled = true;
      unit.recover();
      expect(reloads).toBe(1);

      // Filled + fresh → no reload
      unit.lastLoadedAt = Date.now();
      unit.recover();
      expect(reloads).toBe(1);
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
      expect(reloads >= 2, `rotation never reached two ticks (${reloads})`).toBeTruthy();

      unit.destroy();
      const after = reloads;
      await new Promise((resolve) => setTimeout(resolve, 60));
      expect(reloads, 'destroy stops rotation').toBe(after);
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
      expect(unit.filled, 'reload resets fill state').toBe(false);
      expect(unit.$iframe.src, 'fresh serve URL').not.toBe(firstSrc);

      // The re-armed fill timer tears down an unanswered reload
      await new Promise((resolve) => setTimeout(resolve, 80));
      expect(unit.destroyed).toBe(true);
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

          expect(href.origin + href.pathname).toBe('https://omegajs.dev/');
          expect(href.searchParams.get('utm_source'), 'the host brand id').toBe('test');
          expect(href.searchParams.get('utm_medium')).toBe('omega-vert');
          expect(href.searchParams.get('utm_campaign')).toBe('omega-promo');
          expect(href.searchParams.get('utm_content')).toBe('leaderboard');
          expect([...href.searchParams.keys()].length, 'only the utm set rides along').toBe(4);
        });

        test('Verts Module > click tracking + utm > an unsized promo slot carries no utm_content', async () => {
          await beforeHook();
          await beforeEachHook();
          const href = promoHrefOf(vertsModule.buildPromo(250).srcdoc);

          expect(href.searchParams.get('utm_content')).toBe(null);
          expect(href.searchParams.get('utm_medium')).toBe('omega-vert');
        });

        test('Verts Module > click tracking + utm > a mounted promo tags utm_source with the HOST brand id, not the host page', async () => {
          await beforeHook();
          await beforeEachHook();
          const $host = makeHost();
          const result = getOmega().verts.renderPromo($host, { size: 'rectangle' });
          const href = promoHrefOf(result.unit.$iframe.srcdoc);

          expect(href.searchParams.get('utm_source'), 'the config brand.id').toBe('test');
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

          expect(href.searchParams.get('utm_source'), 'the parent host fallback').toBe('localhost');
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
          expect(serve.searchParams.get('brand'), 'the config brand.id').toBe('test');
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

          expect(new URL(unit.$iframe.src).searchParams.get('brand')).toBe(null);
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

          expect(calls.length, 'exactly one event per click').toBe(1);
          expect(calls[0].name).toBe('vert_click');
          expect(calls[0].params).toStrictEqual({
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

          expect(calls.length, 'exactly one event per click').toBe(1);
          expect(calls[0].name).toBe('vert_click');
          expect(calls[0].params).toStrictEqual({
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

          expect(calls.length).toBe(0);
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
        expect($ins.getAttribute('data-ad-slot'), `${type} slot`).toBe(slot);
      }
    });

    test('Verts Module > adsense slot wiring > _buildIns omits data-ad-slot when the slot is not configured', async () => {
      await beforeHook();
      await beforeEachHook();
      const format = vertsModule.ADSENSE_FORMATS.display;
      const $ins = getOmega().verts._buildIns({ client: 'ca-pub-test' }, 'display', format, {});
      expect($ins.getAttribute('data-ad-slot')).toBe(null);
    });
  }
});
