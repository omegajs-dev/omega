// Renderer-layer suite: verifies the verts auto-bind: a `[data-omega-vert]` element
// inserted into the live DOM is picked up by renderer.js's MutationObserver wiring and
// handed to @omega.js/client's verts module with the type pinned to 'house'.
// The frame is sent into the page as text.

// The harness preload seeds an AdSense client into the config ON PURPOSE and no inhouse
// source, proving the pin: the provider lane is never attempted (no adsbygoogle script,
// no <ins>), and the source-less house render collapses the host. The binding marker
// (data-omega-vert-bound) is a DOM attribute: preload-world expandos don't cross contextIsolation.

const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');

describe('verts auto-bind: live [data-omega-vert] binding, house-lane pin', () => {
  inApp('renderer', ({ test, steps, waitFor }) => {
    const step = steps();
    const poll = { timeout: 3000, interval: 25 };

    test('an inserted [data-omega-vert] element gets bound to the house lane', step(async () => {
      const el = document.createElement('div');
      el.setAttribute('data-omega-vert', 'display');
      el.setAttribute('data-omega-vert-size', 'banner');
      document.body.appendChild(el);

      await waitFor(() => el.dataset.omegaVertBound, poll);
      const bound = el.dataset.omegaVertBound;
      el.remove();
      return bound;
    }), (value) => assert.strictEqual(value, 'house'));

    test('descendants of an inserted subtree bind too', step(async () => {
      const wrap = document.createElement('div');
      wrap.innerHTML = '<section><div id="vertInner" data-omega-vert></div></section>';
      document.body.appendChild(wrap);

      const inner = document.getElementById('vertInner');
      await waitFor(() => inner.dataset.omegaVertBound, poll);
      const bound = inner.dataset.omegaVertBound;
      wrap.remove();
      return bound;
    }), (value) => assert.strictEqual(value, 'house'));

    test('the provider lane is never attempted: no adsbygoogle script or <ins> despite a configured AdSense client', step(async () => {
      const el = document.createElement('div');
      el.setAttribute('data-omega-vert', 'display');
      document.body.appendChild(el);
      await waitFor(() => el.dataset.omegaVertBound, poll);

      // Give any (wrong) provider-lane attempt a beat to surface, then
      // check the AdSense machinery never touched the page.
      await new Promise((r) => setTimeout(r, 300));
      const facts = {
        noScript: document.querySelector('script[src*="adsbygoogle"]') === null,
        noIns: document.querySelector('ins.adsbygoogle') === null,
      };
      el.remove();
      return facts;
    }), ({ noScript, noIns }) => {
      assert.strictEqual(noScript, true);
      assert.strictEqual(noIns, true);
    });

    test('elements without data-omega-vert are untouched', step(async () => {
      const el = document.createElement('div');
      el.className = 'not-an-ad';
      document.body.appendChild(el);

      await new Promise((r) => setTimeout(r, 200));
      const bound = el.hasAttribute('data-omega-vert-bound');
      el.remove();
      return bound;
    }), (value) => assert.strictEqual(value, false));
  });
});
