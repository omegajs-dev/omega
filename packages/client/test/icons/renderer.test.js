/**
 * icon-renderer tests: the ONE Font Awesome DOM auto-render
 * shared by desktop renderers, web pages, and extension pages, plus the
 * instance's wrapper around it (`omega.icons`).
 *
 * The module's own seam is the injected transport `(name, style) => svg`, so the
 * transport here is a real recording function. Everything else is the page's: its
 * elements, its MutationObserver, and the SVG the REAL icon-core pass prepares.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { describe, test, clientPage, SRC } = require('../lib/door.js');

const PAGE = path.join(__dirname, '..', 'lib', 'page');
const modules = {
  renderer: path.join(SRC, 'modules', 'icon-renderer.js'),
  page: path.join(PAGE, 'icons.js'),
  watch: path.join(PAGE, 'watch.js'),
};

const iconTags = (...classes) => classes.map((name) => `<i class="${name}"></i>`).join('');

/** Scan a page of icons once; answer what the transport was asked, sorted, and what the elements hold. */
async function scanned(...classes) {
  const { call } = await clientPage({ html: iconTags(...classes), modules });
  return call(async ({ renderer, page, watch }) => {
    const { calls, resolve } = page.transport();
    renderer.createIconRenderer({ resolve }).scan(document);
    await watch.turn();
    return { calls: calls.sort(), icons: page.icons(), html: document.querySelector('i').innerHTML };
  });
}

describe('icon-renderer', () => {
  test('icon-renderer > rendering > renders a scanned icon and marks it with data-omega-fa', async () => {
    const { calls, icons, html } = await scanned('fa-solid fa-rocket');
    assert.deepStrictEqual(calls, ['solid/rocket']);
    assert.deepStrictEqual(icons, [{ marked: 'solid/rocket', drawn: true }]);
    // The REAL icon-core attribute injection is what lands in the DOM.
    assert.ok(html.includes('aria-hidden="true"'));
    assert.ok(html.includes('viewBox="0 0 512 512"'), 'existing attributes survive');
  });

  test('icon-renderer > rendering > resolves the family/base style pair and the country-flag namespace, each through the one lookup', async () => {
    const { calls, icons } = await scanned('fa-sharp fa-light fa-play', 'fa-regular fa-user', 'fa-rocket', 'omega-flag omega-flag-us');
    assert.deepStrictEqual(calls, ['flags/us', 'regular/user', 'sharp-light/play', 'solid/rocket']);
    assert.deepStrictEqual(icons, ['sharp-light/play', 'regular/user', 'solid/rocket', 'flags/us'].map((marked) => ({ marked, drawn: true })));
  });

  test('icon-renderer > rendering > renders the root itself when the root IS an icon', async () => {
    const { call } = await clientPage({ html: iconTags('fa-brands fa-apple'), modules });
    const seen = await call(async ({ renderer, page, watch }) => {
      const { calls, resolve } = page.transport();
      renderer.createIconRenderer({ resolve }).scan(document.querySelector('i'));
      await watch.turn();
      return { calls, icons: page.icons() };
    });
    assert.deepStrictEqual(seen, { calls: ['brands/apple'], icons: [{ marked: 'brands/apple', drawn: true }] });
  });

  test('icon-renderer > rendering > caches by style/name, one transport call however many elements, and leaves an unchanged one alone', async () => {
    const { call } = await clientPage({ html: iconTags('fa-solid fa-rocket', 'fa-solid fa-rocket', 'fa-regular fa-rocket'), modules });
    const seen = await call(async ({ renderer, page, watch }) => {
      const { calls, resolve } = page.transport();
      const { scan } = renderer.createIconRenderer({ resolve });
      scan(document);
      await watch.turn();
      const drawn = Array.from(document.querySelectorAll('svg'));
      scan(document);
      const kept = drawn.every(($svg) => $svg.isConnected);
      await watch.turn();
      return { calls: calls.sort(), drawn: drawn.length, kept };
    });
    assert.deepStrictEqual(seen, { calls: ['regular/rocket', 'solid/rocket'], drawn: 3, kept: true }, 'a rescan never blanks an icon between frames');
  });

  test('icon-renderer > missing icons never crash > an unknown icon, or a transport that throws, leaves the element empty but MARKED', async () => {
    const { call } = await clientPage({ html: iconTags('fa-solid fa-not-a-real-icon', 'fa-solid fa-rocket'), modules });
    const seen = await call(async ({ renderer, page, watch }) => {
      const { resolve } = page.transport((key) => {
        if (key === 'solid/rocket') throw new Error('ipc channel closed');
        return null;
      });
      renderer.createIconRenderer({ resolve }).scan(document);
      await watch.turn();
      return page.icons();
    });
    assert.deepStrictEqual(seen, [{ marked: 'solid/not-a-real-icon', drawn: false }, { marked: 'solid/rocket', drawn: false }]);
  });

  test('icon-renderer > missing icons never crash > classes that parse to no valid icon are not rendered at all', async () => {
    const { calls, icons } = await scanned('fa-solid', 'fa-2x fa-fw', 'fa-solid fa-Rocket');
    assert.deepStrictEqual(calls, []);
    assert.deepStrictEqual(icons, Array(3).fill({ marked: null, drawn: false }));
  });

  test('icon-renderer > re-render semantics > a changed class renders the new icon, and dropping the icon NAME clears it', async () => {
    const { call } = await clientPage({ html: iconTags('fa-solid fa-rocket'), modules });
    const seen = await call(async ({ renderer, page, watch }) => {
      const { calls, resolve } = page.transport();
      const { scan } = renderer.createIconRenderer({ resolve });
      const held = [];
      // Modifiers only, last: still an fa- element, but no icon name left.
      for (const name of ['fa-solid fa-rocket', 'fa-regular fa-star', 'fa-2x fa-fw']) {
        document.querySelector('i').className = name;
        scan(document);
        await watch.turn();
        held.push(...page.icons());
      }
      return { calls, held };
    });
    assert.deepStrictEqual(seen.calls, ['solid/rocket', 'regular/star']);
    assert.deepStrictEqual(seen.held, [{ marked: 'solid/rocket', drawn: true }, { marked: 'regular/star', drawn: true }, { marked: null, drawn: false }]);
  });

  test('icon-renderer > re-render semantics > a class change mid-flight discards the stale SVG, and a detached element never receives its own', async () => {
    const { call } = await clientPage({ html: iconTags('fa-solid fa-slow', 'fa-solid fa-gone'), modules });
    const seen = await call(async ({ renderer, page, watch }) => {
      const { resolve, open } = page.heldTransport();
      const { scan } = renderer.createIconRenderer({ resolve });
      const [$icon, $gone] = document.querySelectorAll('i');
      scan(document);
      await watch.turn();

      // The classes change before the first transport answers.
      $icon.className = 'fa-solid fa-fast';
      $gone.remove();
      scan(document);
      await watch.turn();

      open('solid/slow');
      open('solid/gone');
      await watch.turn();
      const stale = [$icon.innerHTML, $gone.innerHTML];
      open('solid/fast');
      await watch.turn();
      return { stale, icons: page.icons() };
    });
    assert.deepStrictEqual(seen, { stale: ['', ''], icons: [{ marked: 'solid/fast', drawn: true }] }, 'only the current answer lands');
  });

  test('icon-renderer > start / stop > scans what is there, then renders an insertion, a class change, and the loss of every fa- class', async () => {
    const { call } = await clientPage({ html: iconTags('fa-solid fa-rocket'), modules });
    const seen = await call(async ({ renderer, page, watch }) => {
      const { calls, resolve } = page.transport();
      renderer.createIconRenderer({ resolve }).start();
      const steps = [
        () => {},
        () => document.body.insertAdjacentHTML('beforeend', '<p><i class="fa-solid fa-plus"></i></p>'),
        () => { document.querySelector('i').className = 'fa-regular fa-star'; },
        // An element outside i[class*="fa-"]: the data-omega-fa half of the
        // observer selector is what keeps the clear reachable.
        () => { document.querySelector('i').className = 'plain'; },
      ];
      const held = [];
      for (const step of steps) {
        step();
        await watch.turn();
        held.push(page.icons());
      }
      return { calls, held };
    });

    const plus = { marked: 'solid/plus', drawn: true };
    assert.deepStrictEqual(seen.calls, ['solid/rocket', 'solid/plus', 'regular/star']);
    assert.deepStrictEqual(seen.held, [
      [{ marked: 'solid/rocket', drawn: true }],
      [{ marked: 'solid/rocket', drawn: true }, plus],
      [{ marked: 'regular/star', drawn: true }, plus],
      [{ marked: null, drawn: false }, plus],
    ]);
  });

  test('icon-renderer > start / stop > a still-loading document defers until DOMContentLoaded', async () => {
    const { call } = await clientPage({ modules });
    const seen = await call(async ({ renderer, page, watch }) => {
      const { calls, resolve } = page.transport();
      // Written into again, the document is loading until it is closed
      document.open();
      document.write('<i class="fa-solid fa-rocket"></i>');
      renderer.createIconRenderer({ resolve }).start();
      await watch.turn();
      const loading = { state: document.readyState, calls: calls.length };
      document.close();
      await watch.until(() => document.readyState !== 'loading');
      await watch.turn();
      return { loading, calls, icons: page.icons() };
    });
    assert.deepStrictEqual(seen, {
      loading: { state: 'loading', calls: 0 },
      calls: ['solid/rocket'],
      icons: [{ marked: 'solid/rocket', drawn: true }],
    });
  });

  test('icon-renderer > start / stop > start is idempotent, stop disconnects and drops the cache, and neither minds being called with nothing to do', async () => {
    const { call } = await clientPage({ html: iconTags('fa-solid fa-rocket'), modules });
    const seen = await call(async ({ renderer, page, watch }) => {
      const { calls, resolve } = page.transport();
      const observed = watch.callsOf(MutationObserver.prototype, 'observe');
      const { start, stop } = renderer.createIconRenderer({ resolve });
      stop();
      start(null);
      const idle = observed.length;

      start();
      start();
      await watch.turn();
      const started = { observed: observed.length, calls: calls.length };

      stop();
      document.querySelector('i').className = 'fa-solid fa-star';
      await watch.turn();
      const stopped = calls.length;

      // A cleared cache means the next start really re-resolves
      document.querySelector('i').className = 'fa-solid fa-rocket';
      document.querySelector('i').removeAttribute('data-omega-fa');
      start();
      await watch.turn();
      return { idle, started, stopped, calls };
    });
    assert.deepStrictEqual(seen, {
      idle: 0, started: { observed: 1, calls: 1 }, stopped: 1, calls: ['solid/rocket', 'solid/rocket'],
    });
  });

  test('Icons (omega.icons) > refuses a scan before start() binds a transport, and after stop() drops it', async () => {
    const { call } = await clientPage({ modules });
    const refused = { message: /before icons\.start\(\)/ };
    await assert.rejects(call(({ omega }) => omega.icons.scan(document)), refused);
    await call(({ omega, page }) => {
      omega.icons.start({ resolve: page.transport().resolve });
      omega.icons.stop();
    });
    await assert.rejects(call(({ omega }) => omega.icons.scan(document)), refused);
  });

  test('Icons (omega.icons) > renders through the transport start() bound, and keeps it on a second start()', async () => {
    const { call } = await clientPage({ modules });
    const seen = await call(async ({ omega, page, watch }) => {
      const first = page.transport();
      const second = page.transport();
      omega.icons.start({ resolve: first.resolve });
      omega.icons.start({ resolve: second.resolve });
      document.body.innerHTML = '<i class="fa-solid fa-rocket"></i>';
      omega.icons.scan(document);
      await watch.turn();
      return { first: first.calls, second: second.calls, icons: page.icons() };
    });
    assert.deepStrictEqual(seen, { first: ['solid/rocket'], second: [], icons: [{ marked: 'solid/rocket', drawn: true }] }, 'the first transport answers');
  });
});
