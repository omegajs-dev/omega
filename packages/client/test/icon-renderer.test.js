/**
 * icon-renderer tests — the ONE Font Awesome DOM auto-render (C4 cp112)
 * shared by desktop renderers, web pages, and extension pages, plus the
 * instance's wrapper around it (`omega.icons`). ESM like its siblings,
 * required straight from dist (require(esm)) like desktop main does.
 *
 * The module's own seam is the injected transport `(name, style) => svg`, so
 * the transport here is a real recording function, not a stub of the module.
 * The DOM is the hand-rolled minimum this suite drives (the shared setup.js
 * convention — Node has no DOM and the package pulls in no jsdom); the SVG
 * that lands is produced by the REAL icon-core injectSvgAttributes pass.
 */
const { describe, test, before, after, expect } = require('@omega.js/devkit/test');
require('./setup.js');
const path = require('path');
const { createOmega, clearStorage, disposeOmega } = require('./helpers.js');

const beforeEachHook = clearStorage;

const DIST_PATH = path.join(__dirname, '..', 'dist', 'modules', 'icon-renderer.js');
const ICONS_DIST_PATH = path.join(__dirname, '..', 'dist', 'modules', 'icons.js');

const RAW_SVG = '<svg viewBox="0 0 512 512"><path d="M0 0h512v512H0z"/></svg>';

// ─── The minimum DOM the module touches ───

function makeIcon(className) {
  const el = {
    tagName: 'I',
    className,
    dataset: {},
    innerHTML: '',
    isConnected: true,
    children: [],
    get classList() {
      return String(el.className).split(/\s+/).filter(Boolean);
    },
    matches(selector) {
      if (selector.includes('i[data-omega-fa]') && el.dataset.omegaFa !== undefined) return true;
      if (selector.includes('omega-flag-') && /(^|\s)omega-flag-/.test(el.className)) return true;
      return /i\[class\*="fa-"\]/.test(selector) && /(^|\s)fa-/.test(el.className);
    },
    querySelector(selector) {
      return selector === 'svg' && el.innerHTML.includes('<svg') ? {} : null;
    },
    querySelectorAll() {
      return [];
    },
  };
  return el;
}

function makeRoot(children) {
  return {
    children,
    matches: () => false,
    querySelector: () => null,
    querySelectorAll: (selector) => children.filter((child) => child.matches(selector)),
  };
}

// A recording transport: resolves each icon and counts the calls per key.
function transport(svgFor = () => RAW_SVG) {
  const calls = [];
  const resolve = async (name, style) => {
    calls.push(`${style}/${name}`);
    return svgFor(name, style);
  };
  return { calls, resolve };
}

// The module resolves asynchronously; let the microtask queue drain.
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('icon-renderer', () => {
  before(() => createOmega());
  after(() => disposeOmega());

  {
    let createIconRenderer;

    let beforeHookRun;
    const beforeHook = () => (beforeHookRun ||= Promise.resolve().then(() => (() => {
      // Guard against a targeted run testing stale output — dist is built by prepare.
      expect(require('fs').existsSync(DIST_PATH), 'dist/modules/icon-renderer.js exists after prepare').toBeTruthy();
      ({ createIconRenderer } = require(DIST_PATH));
    })()));

    test('icon-renderer > rendering > renders a scanned icon and marks it with data-omega-fa', async () => {
      await beforeHook();
      await beforeEachHook();
      const { calls, resolve } = transport();
      const icon = makeIcon('fa-solid fa-rocket');

      createIconRenderer({ resolve }).scan(makeRoot([icon]));
      await settle();

      expect(calls).toStrictEqual(['solid/rocket']);
      expect(icon.dataset.omegaFa).toBe('solid/rocket');
      // The REAL icon-core attribute injection is what lands in the DOM.
      expect(icon.innerHTML.includes('<svg')).toBeTruthy();
      expect(icon.innerHTML.includes('aria-hidden="true"')).toBeTruthy();
      expect(icon.innerHTML.includes('viewBox="0 0 512 512"'), 'existing attributes survive').toBeTruthy();
    });

    test('icon-renderer > rendering > #619: renders the country-flag namespace through the same lookup', async () => {
      await beforeHook();
      await beforeEachHook();
      const { calls, resolve } = transport();
      const flag = makeIcon('omega-flag omega-flag-us');

      createIconRenderer({ resolve }).scan(makeRoot([flag]));
      await settle();

      expect(calls).toStrictEqual(['flags/us']);
      expect(flag.dataset.omegaFa).toBe('flags/us');
      expect(flag.innerHTML.includes('<svg')).toBeTruthy();
    });

    test('icon-renderer > rendering > renders the root itself when the root IS an icon', async () => {
      await beforeHook();
      await beforeEachHook();
      const { calls, resolve } = transport();
      const icon = makeIcon('fa-brands fa-apple');

      createIconRenderer({ resolve }).scan(icon);
      await settle();

      expect(calls).toStrictEqual(['brands/apple']);
      expect(icon.dataset.omegaFa).toBe('brands/apple');
    });

    test('icon-renderer > rendering > resolves the family/base style pair, not just the base', async () => {
      await beforeHook();
      await beforeEachHook();
      const { calls, resolve } = transport();
      const icons = [
        makeIcon('fa-sharp fa-light fa-play'),
        makeIcon('fa-regular fa-user'),
        makeIcon('fa-rocket'),
      ];

      createIconRenderer({ resolve }).scan(makeRoot(icons));
      await settle();

      expect(calls.sort()).toStrictEqual(['regular/user', 'sharp-light/play', 'solid/rocket']);
    });

    test('icon-renderer > rendering > caches by style/name — one transport call however many elements', async () => {
      await beforeHook();
      await beforeEachHook();
      const { calls, resolve } = transport();
      const icons = [
        makeIcon('fa-solid fa-rocket'),
        makeIcon('fa-solid fa-rocket'),
        makeIcon('fa-regular fa-rocket'),
      ];
      const renderer = createIconRenderer({ resolve });

      renderer.scan(makeRoot(icons));
      await settle();
      renderer.scan(makeRoot(icons));
      await settle();

      expect(calls.sort()).toStrictEqual(['regular/rocket', 'solid/rocket']);
      expect(icons[1].innerHTML.includes('<svg')).toBe(true);
    });

    test('icon-renderer > missing icons never crash > an unknown icon leaves the element empty but MARKED', async () => {
      await beforeHook();
      await beforeEachHook();
      const { resolve } = transport(() => null);
      const icon = makeIcon('fa-solid fa-not-a-real-icon');

      createIconRenderer({ resolve }).scan(makeRoot([icon]));
      await settle();

      expect(icon.innerHTML).toBe('');
      expect(icon.dataset.omegaFa).toBe('solid/not-a-real-icon');
    });

    test('icon-renderer > missing icons never crash > a transport that throws resolves to nothing, never a rejection', async () => {
      await beforeHook();
      await beforeEachHook();
      const icon = makeIcon('fa-solid fa-rocket');
      const resolve = async () => { throw new Error('ipc channel closed'); };

      createIconRenderer({ resolve }).scan(makeRoot([icon]));
      await settle();

      expect(icon.innerHTML).toBe('');
      expect(icon.dataset.omegaFa).toBe('solid/rocket');
    });

    test('icon-renderer > missing icons never crash > classes that parse to no valid icon are not rendered at all', async () => {
      await beforeHook();
      await beforeEachHook();
      const { calls, resolve } = transport();
      const icons = [
        makeIcon('fa-solid'),
        makeIcon('fa-2x fa-fw'),
        makeIcon('fa-solid fa-Rocket'),
      ];

      createIconRenderer({ resolve }).scan(makeRoot(icons));
      await settle();

      expect(calls).toStrictEqual([]);
      expect(icons.map((icon) => icon.dataset.omegaFa)).toStrictEqual([undefined, undefined, undefined]);
    });

    test('icon-renderer > re-render semantics > a changed class renders the new icon', async () => {
      await beforeHook();
      await beforeEachHook();
      const { calls, resolve } = transport();
      const icon = makeIcon('fa-solid fa-rocket');
      const renderer = createIconRenderer({ resolve });

      renderer.scan(makeRoot([icon]));
      await settle();

      icon.className = 'fa-regular fa-star';
      renderer.scan(makeRoot([icon]));
      await settle();

      expect(calls).toStrictEqual(['solid/rocket', 'regular/star']);
      expect(icon.dataset.omegaFa).toBe('regular/star');
    });

    test('icon-renderer > re-render semantics > an unchanged element is left alone — no clear, no re-resolve', async () => {
      await beforeHook();
      await beforeEachHook();
      const { calls, resolve } = transport();
      const icon = makeIcon('fa-solid fa-rocket');
      const renderer = createIconRenderer({ resolve });

      renderer.scan(makeRoot([icon]));
      await settle();
      const rendered = icon.innerHTML;

      renderer.scan(makeRoot([icon]));
      expect(icon.innerHTML, 'never blanks between frames').toBe(rendered);
      await settle();

      expect(calls).toStrictEqual(['solid/rocket']);
    });

    test('icon-renderer > re-render semantics > dropping the icon NAME clears a previously rendered icon', async () => {
      await beforeHook();
      await beforeEachHook();
      const { resolve } = transport();
      const icon = makeIcon('fa-solid fa-rocket');
      const renderer = createIconRenderer({ resolve });

      renderer.scan(makeRoot([icon]));
      await settle();
      expect(icon.innerHTML.includes('<svg')).toBeTruthy();

      // Modifiers only — still an fa- element, but no icon name left.
      icon.className = 'fa-2x fa-fw';
      renderer.scan(makeRoot([icon]));
      await settle();

      expect(icon.innerHTML).toBe('');
      expect(icon.dataset.omegaFa).toBe(undefined);
    });

    test('icon-renderer > re-render semantics > a class change mid-flight discards the stale SVG', async () => {
      await beforeHook();
      await beforeEachHook();
      const gates = new Map();
      const calls = [];
      const resolve = (name, style) => {
        calls.push(`${style}/${name}`);
        return new Promise((done) => gates.set(`${style}/${name}`, done));
      };
      const icon = makeIcon('fa-solid fa-slow');
      const renderer = createIconRenderer({ resolve });

      renderer.scan(makeRoot([icon]));
      await settle();

      // The classes change before the first transport answers.
      icon.className = 'fa-solid fa-fast';
      renderer.scan(makeRoot([icon]));
      await settle();

      gates.get('solid/slow')(RAW_SVG);
      await settle();
      expect(icon.innerHTML, 'the stale answer never lands').toBe('');

      gates.get('solid/fast')(RAW_SVG);
      await settle();
      expect(icon.innerHTML.includes('<svg'), 'the current answer does').toBeTruthy();
      expect(icon.dataset.omegaFa).toBe('solid/fast');
    });

    test('icon-renderer > re-render semantics > a detached element never receives its SVG', async () => {
      await beforeHook();
      await beforeEachHook();
      const gates = new Map();
      const resolve = (name, style) => new Promise((done) => gates.set(`${style}/${name}`, done));
      const icon = makeIcon('fa-solid fa-rocket');

      createIconRenderer({ resolve }).scan(makeRoot([icon]));
      await settle();

      icon.isConnected = false;
      gates.get('solid/rocket')(RAW_SVG);
      await settle();

      expect(icon.innerHTML).toBe('');
    });

    {
        // MutationObserver is a platform API Node does not ship; this stand-in
        // records what the module asks for and lets the test deliver mutations.
        let observers;

        const beforeEachHook2 = () => {
          observers = [];
          global.MutationObserver = class {
            constructor(callback) {
              this.callback = callback;
              this.options = null;
              this.disconnected = false;
              observers.push(this);
            }

            observe(target, options) {
              this.target = target;
              this.options = options;
            }

            disconnect() {
              this.disconnected = true;
            }
          };
        };

        const afterEachHook = () => {
          delete global.MutationObserver;
        };

        function makeDoc(children, readyState = 'complete') {
          const listeners = {};
          return {
            readyState,
            documentElement: makeRoot(children),
            addEventListener: (event, handler) => { listeners[event] = handler; },
            fire: (event) => listeners[event] && listeners[event](),
          };
        }

        test('icon-renderer > start / stop > observes insertions AND class changes, then scans what is already there', async (t) => {
          await beforeHook();
          await beforeEachHook();
          beforeEachHook2();
          t.after(afterEachHook);
          const { calls, resolve } = transport();
          const icon = makeIcon('fa-solid fa-rocket');
          const doc = makeDoc([icon]);

          createIconRenderer({ resolve }).start(doc);
          await settle();

          expect(observers.length).toBe(1);
          expect(observers[0].target).toBe(doc.documentElement);
          expect(observers[0].options).toStrictEqual({
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ['class'],
          });
          expect(calls).toStrictEqual(['solid/rocket']);
        });

        test('icon-renderer > start / stop > an inserted element is scanned; a class mutation re-renders its target', async (t) => {
          await beforeHook();
          await beforeEachHook();
          beforeEachHook2();
          t.after(afterEachHook);
          const { calls, resolve } = transport();
          const doc = makeDoc([]);
          createIconRenderer({ resolve }).start(doc);
          await settle();

          const inserted = makeIcon('fa-solid fa-plus');
          inserted.nodeType = 1;
          observers[0].callback([{ type: 'childList', addedNodes: [inserted] }]);
          await settle();

          const changed = makeIcon('fa-regular fa-star');
          observers[0].callback([{ type: 'attributes', target: changed }]);
          await settle();

          expect(calls).toStrictEqual(['solid/plus', 'regular/star']);
          expect(inserted.dataset.omegaFa).toBe('solid/plus');
          expect(changed.dataset.omegaFa).toBe('regular/star');
        });

        test('icon-renderer > start / stop > a class mutation that removes every fa- class still clears the icon', async (t) => {
          await beforeHook();
          await beforeEachHook();
          beforeEachHook2();
          t.after(afterEachHook);
          const { resolve } = transport();
          const icon = makeIcon('fa-solid fa-rocket');
          const doc = makeDoc([icon]);
          createIconRenderer({ resolve }).start(doc);
          await settle();
          expect(icon.innerHTML.includes('<svg')).toBeTruthy();

          // The element no longer matches i[class*="fa-"] — the data-omega-fa
          // half of the observer selector is what keeps the clear reachable.
          icon.className = 'plain';
          observers[0].callback([{ type: 'attributes', target: icon }]);
          await settle();

          expect(icon.innerHTML).toBe('');
          expect(icon.dataset.omegaFa).toBe(undefined);
        });

        test('icon-renderer > start / stop > a still-loading document defers until DOMContentLoaded', async (t) => {
          await beforeHook();
          await beforeEachHook();
          beforeEachHook2();
          t.after(afterEachHook);
          const { calls, resolve } = transport();
          const icon = makeIcon('fa-solid fa-rocket');
          const doc = makeDoc([icon], 'loading');

          createIconRenderer({ resolve }).start(doc);
          await settle();

          expect(observers.length).toBe(0);
          expect(calls).toStrictEqual([]);

          doc.fire('DOMContentLoaded');
          await settle();

          expect(observers.length).toBe(1);
          expect(calls).toStrictEqual(['solid/rocket']);
        });

        test('icon-renderer > start / stop > start is idempotent and a doc-less environment is a no-op', async (t) => {
          await beforeHook();
          await beforeEachHook();
          beforeEachHook2();
          t.after(afterEachHook);
          const { calls, resolve } = transport();
          const doc = makeDoc([makeIcon('fa-solid fa-rocket')]);
          const renderer = createIconRenderer({ resolve });

          renderer.start(doc);
          renderer.start(doc);
          await settle();

          expect(observers.length).toBe(1);
          expect(calls).toStrictEqual(['solid/rocket']);

          createIconRenderer({ resolve }).start(null);
          expect(observers.length).toBe(1);
        });

        test('icon-renderer > start / stop > stop disconnects the observer and drops the cache', async (t) => {
          await beforeHook();
          await beforeEachHook();
          beforeEachHook2();
          t.after(afterEachHook);
          const { calls, resolve } = transport();
          const doc = makeDoc([makeIcon('fa-solid fa-rocket')]);
          const renderer = createIconRenderer({ resolve });

          renderer.start(doc);
          await settle();
          renderer.stop();

          expect(observers[0].disconnected).toBe(true);

          // A cleared cache means the next start really re-resolves...
          renderer.start(makeDoc([makeIcon('fa-solid fa-rocket')]));
          await settle();

          expect(calls).toStrictEqual(['solid/rocket', 'solid/rocket']);
          expect(observers.length, '...and starts a fresh observer').toBe(2);
        });

        test('icon-renderer > start / stop > stop before start is harmless', async (t) => {
          await beforeHook();
          await beforeEachHook();
          beforeEachHook2();
          t.after(afterEachHook);
          const { resolve } = transport();

          createIconRenderer({ resolve }).stop();

          expect(observers.length).toBe(0);
        });
    }
  }

  {
    let Icons;

    let beforeHook2Run;
    const beforeHook2 = () => (beforeHook2Run ||= Promise.resolve().then(() => (() => {
      Icons = require(ICONS_DIST_PATH).default;
    })()));

    // A document still parsing: start() defers its observer to
    // DOMContentLoaded, which this suite never fires, so the transport binding
    // is all a start() does here.
    const loadingDoc = () => ({ readyState: 'loading', addEventListener: () => {} });

    test('Icons (omega.icons) > refuses a scan before start() binds a transport', async () => {
      await beforeHook2();
      await beforeEachHook();
      expect(() => new Icons().scan(makeRoot([]))).toThrow(/before icons\.start\(\)/);
    });

    test('Icons (omega.icons) > renders through the transport start() bound, and keeps it on a second start()', async () => {
      await beforeHook2();
      await beforeEachHook();
      const icons = new Icons();
      const first = transport();
      const second = transport();
      const icon = makeIcon('fa-solid fa-rocket');

      icons.start({ resolve: first.resolve }, loadingDoc());
      icons.start({ resolve: second.resolve }, loadingDoc());
      icons.scan(makeRoot([icon]));
      await settle();

      expect(first.calls, 'the first transport answers').toStrictEqual(['solid/rocket']);
      expect(second.calls, 'a second start() binds nothing new').toStrictEqual([]);
      expect(icon.innerHTML.includes('<svg'), 'the icon rendered').toBeTruthy();
    });

    test('Icons (omega.icons) > stop() drops the transport, so a later scan fails loudly until start() again', async () => {
      await beforeHook2();
      await beforeEachHook();
      const icons = new Icons();

      icons.start({ resolve: transport().resolve }, loadingDoc());
      icons.stop();

      expect(() => icons.scan(makeRoot([]))).toThrow(/before icons\.start\(\)/);
    });
  }
});
