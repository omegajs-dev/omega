// Renderer-layer suite: verifies @omega.js/desktop's zero-setup Bootstrap tooltips: the
// prebuilt Bootstrap bundle (Popper inlined) loads, every `[data-bs-toggle="tooltip"]`
// element is auto-initialized (including ones inserted after boot), title changes update
// the live instance, and removal disposes it. Real DOM, real Bootstrap.

// The harness wires the renderer instance in the PRELOAD world (contextIsolation), so
// instance-level checks and the show trigger go through the `window.__omegaTestTooltip`
// probe: page-world synthetic mouse events can't reach preload-world listeners. Consumer
// boot suites cover real hover and `window.bootstrap`. The frame is sent into the page as text.

const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');

describe('bootstrap tooltips auto-init', () => {
  inApp('renderer', ({ test, steps, waitFor }) => {
    const step = steps();
    const poll = { timeout: 3000, interval: 25 };

    test('the Bootstrap bundle loads: Tooltip is available', step(() => {
      if (!window.__omegaTestTooltip.available()) {
        throw new Error(`Bootstrap bundle failed to load: ${window.__omegaTestTooltip.error() || '(no require error, wiring bailed earlier)'}`);
      }
      return window.__omegaTestTooltip.available();
    }), (value) => assert.strictEqual(value, true));

    test('an inserted [data-bs-toggle="tooltip"] element is auto-initialized and renders its title', step(async () => {
      const el = document.createElement('button');
      el.type = 'button';
      el.id = 'tt-show';
      el.setAttribute('data-bs-toggle', 'tooltip');
      el.setAttribute('data-bs-title', 'Hello from @omega.js/desktop');
      el.textContent = 'hover me';
      document.body.appendChild(el);

      // The auto-init observer creates the instance without any consumer code.
      await waitFor(() => window.__omegaTestTooltip.hasInstance('tt-show'), poll);

      const shown = window.__omegaTestTooltip.showDirect('tt-show');
      await waitFor(() => document.querySelector('.tooltip .tooltip-inner'), poll);
      const text = document.querySelector('.tooltip .tooltip-inner').textContent;

      // Removing the host while shown must clean up the tip (dispose path).
      el.remove();
      await waitFor(() => !document.querySelector('.tooltip'), poll);
      return { shown, text };
    }), ({ shown, text }) => {
      assert.strictEqual(shown, true);
      assert.strictEqual(text, 'Hello from @omega.js/desktop');
    });

    test('changing data-bs-title updates the live instance', step(async () => {
      const el = document.createElement('button');
      el.type = 'button';
      el.id = 'tt-retitle';
      el.setAttribute('data-bs-toggle', 'tooltip');
      el.setAttribute('data-bs-title', 'before');
      document.body.appendChild(el);
      await waitFor(() => window.__omegaTestTooltip.hasInstance('tt-retitle'), poll);

      el.setAttribute('data-bs-title', 'after');
      // The observer applies setContent asynchronously (mutation microtask):
      // give it a beat, then show and read the rendered text.
      await new Promise((r) => setTimeout(r, 100));
      const shown = window.__omegaTestTooltip.showDirect('tt-retitle');
      await waitFor(() => document.querySelector('.tooltip .tooltip-inner'), poll);
      const text = document.querySelector('.tooltip .tooltip-inner').textContent;

      el.remove();
      await waitFor(() => !document.querySelector('.tooltip'), poll);
      return { shown, text };
    }), ({ shown, text }) => {
      assert.strictEqual(shown, true);
      assert.strictEqual(text, 'after');
    });

    test('a title-only host initializes ONCE and the renderer stays responsive (the observer/dispose loop regression)', step(async () => {
      // A host with a PLAIN `title` (no data-bs-title): Bootstrap's constructor MOVES
      // title to data-bs-original-title, which the observer must read as a live title,
      // or it disposes (which RESTORES title) and re-inits forever: a MutationObserver
      // microtask storm that freezes the whole renderer.
      const el = document.createElement('button');
      el.type = 'button';
      el.id = 'tt-title-only';
      el.setAttribute('data-bs-toggle', 'tooltip');
      el.setAttribute('title', 'plain title');
      document.body.appendChild(el);

      await waitFor(() => window.__omegaTestTooltip.hasInstance('tt-title-only'), poll);

      // The loop starved macrotasks: a timer firing IS the proof the
      // main thread survived the mutation settling.
      const responsive = await new Promise((resolve) => setTimeout(() => resolve(true), 150));

      // Stable end state: title moved into Bootstrap's bookkeeping, the
      // instance alive, and the tip renders the original text.
      const facts = {
        responsive,
        hasTitle: el.hasAttribute('title'),
        originalTitle: el.getAttribute('data-bs-original-title'),
        hasInstance: window.__omegaTestTooltip.hasInstance('tt-title-only'),
        shown: window.__omegaTestTooltip.showDirect('tt-title-only'),
      };
      await waitFor(() => document.querySelector('.tooltip .tooltip-inner'), poll);
      facts.text = document.querySelector('.tooltip .tooltip-inner').textContent;

      el.remove();
      await waitFor(() => !document.querySelector('.tooltip'), poll);
      return facts;
    }), ({ responsive, hasTitle, originalTitle, hasInstance, shown, text }) => {
      assert.strictEqual(responsive, true);
      assert.strictEqual(hasTitle, false);
      assert.strictEqual(originalTitle, 'plain title');
      assert.strictEqual(hasInstance, true);
      assert.strictEqual(shown, true);
      assert.strictEqual(text, 'plain title');
    });

    test('removing a tooltip host disposes its instance', step(async () => {
      const el = document.createElement('button');
      el.type = 'button';
      el.id = 'tt-dispose';
      el.setAttribute('data-bs-toggle', 'tooltip');
      el.setAttribute('data-bs-title', 'bye');
      document.body.appendChild(el);
      await waitFor(() => window.__omegaTestTooltip.hasInstance('tt-dispose'), poll);

      el.remove();
      await waitFor(() => !window.__omegaTestTooltip.hasInstance('tt-dispose'), poll);
      return window.__omegaTestTooltip.hasInstance('tt-dispose');
    }), (value) => assert.strictEqual(value, false));
  });
});
