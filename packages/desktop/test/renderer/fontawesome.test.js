// Renderer-layer suite: verifies the `window.desktop.fontawesome` bridge and the
// REAL auto-render pipeline: an `<i class="fa-solid fa-*">` inserted into the
// live DOM gets the bundled SVG injected by renderer.js's MutationObserver.
// Runs inside a hidden BrowserWindow; the frame is sent into the page as text.

const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');

describe('fontawesome bridge + auto-render', () => {
  inApp('renderer', ({ test, steps, waitFor }) => {
    const step = steps();
    const poll = { timeout: 3000, interval: 25 };

    test('window.desktop.fontawesome.get is exposed and resolves an SVG', step(async () => {
      const getType = typeof window.desktop.fontawesome.get;
      const svg = await window.desktop.fontawesome.get('play');
      return {
        getType,
        svgType: typeof svg,
        svgOpens: svg.startsWith('<svg '),
        currentColor: svg.includes('fill="currentColor"'),
      };
    }), ({ getType, svgType, svgOpens, currentColor }) => {
      assert.strictEqual(getType, 'function');
      assert.strictEqual(svgType, 'string');
      assert.strictEqual(svgOpens, true);
      assert.strictEqual(currentColor, true);
    });

    test('unknown icons resolve to null over the bridge', step(async () => {
      const svg = await window.desktop.fontawesome.get('definitely-not-an-icon-xyz');
      return svg;
    }), (value) => assert.strictEqual(value, null));

    test('an inserted <i class="fa-solid fa-play"> gets the SVG injected', step(async () => {
      const el = document.createElement('i');
      el.className = 'fa-solid fa-play me-2';
      document.body.appendChild(el);

      await waitFor(() => el.querySelector('svg'), poll);
      const svg = el.querySelector('svg');
      const facts = { width: svg.getAttribute('width'), fill: svg.getAttribute('fill'), omegaFa: el.dataset.omegaFa };
      el.remove();
      return facts;
    }), ({ width, fill, omegaFa }) => {
      assert.strictEqual(width, '1em');
      assert.strictEqual(fill, 'currentColor');
      assert.strictEqual(omegaFa, 'solid/play');
    });

    test('injected SVGs render with overflow visible (FA Pro 7 glyphs overshoot their viewBox)', step(async () => {
      // fa-lock draws its shackle above the viewBox top (y=-32 in 0 0 384 512):
      // with the SVG-root default (overflow: hidden) the shackle clips flat. The
      // COMPUTED style is the proof the fix reaches the paint, not just the markup.
      const el = document.createElement('i');
      el.className = 'fa-solid fa-lock';
      document.body.appendChild(el);

      await waitFor(() => el.querySelector('svg'), poll);
      const overflow = getComputedStyle(el.querySelector('svg')).overflow;
      el.remove();
      return overflow;
    }), (value) => assert.strictEqual(value, 'visible'));

    test('fa-brands picks the brands style; modifier classes are not names', step(async () => {
      const el = document.createElement('i');
      el.className = 'fa-brands fa-fw fa-github';
      document.body.appendChild(el);

      await waitFor(() => el.querySelector('svg'), poll);
      const omegaFa = el.dataset.omegaFa;
      el.remove();
      return omegaFa;
    }), (value) => assert.strictEqual(value, 'brands/github')); // not 'fw'

    test('Pro family/weight classes request the composed style: never a wrong-style fallback (cp111)', step(async () => {
      // Without a Pro set, `fa-light fa-play` must stay EMPTY (style 'light'
      // resolves null), never the SOLID glyph. With Pro supplied it lights up
      // for real; either way an SVG here may only be a non-solid one.
      const el = document.createElement('i');
      el.className = 'fa-light fa-play';
      document.body.appendChild(el);

      await waitFor(() => el.dataset.omegaFa, poll);
      const lightMark = el.dataset.omegaFa;
      const lightSvg = await window.desktop.fontawesome.get('play', 'light');
      await new Promise((r) => setTimeout(r, 150));
      const lightRendered = el.querySelector('svg') !== null;

      // sharp + weight composes: `fa-sharp fa-light` asks for sharp-light.
      const sharpSvg = await window.desktop.fontawesome.get('play', 'sharp-light');
      const el2 = document.createElement('i');
      el2.className = 'fa-sharp fa-light fa-play';
      document.body.appendChild(el2);
      await waitFor(() => el2.dataset.omegaFa === 'sharp-light/play', poll);
      await new Promise((r) => setTimeout(r, 150));
      const sharpRendered = el2.querySelector('svg') !== null;

      el.remove();
      el2.remove();
      return { lightMark, lightRendered, lightResolved: lightSvg !== null, sharpRendered, sharpResolved: sharpSvg !== null };
    }), ({ lightMark, lightRendered, lightResolved, sharpRendered, sharpResolved }) => {
      assert.strictEqual(lightMark, 'light/play'); // family/weight classes are never names
      assert.strictEqual(lightRendered, lightResolved);
      assert.strictEqual(sharpRendered, sharpResolved);
    });

    test('changing fa-* classes on a RENDERED element re-renders it in place (cp112)', step(async () => {
      const el = document.createElement('i');
      el.className = 'fa-solid fa-play';
      document.body.appendChild(el);
      await waitFor(() => el.dataset.omegaFa === 'solid/play' && el.querySelector('svg'), poll);
      const playSvg = el.innerHTML;

      // The dynamic MUST: set fa-{icon} via JS on an EXISTING element.
      el.className = 'fa-solid fa-lock';
      await waitFor(() => el.dataset.omegaFa === 'solid/lock' && el.querySelector('svg'), poll);
      const swapped = el.innerHTML !== playSvg;

      // Dropping the icon classes clears the rendered SVG.
      el.className = 'me-2';
      await waitFor(() => !el.dataset.omegaFa, poll);
      const cleared = el.querySelector('svg') === null;
      el.remove();
      return { swapped, cleared };
    }), ({ swapped, cleared }) => {
      assert.strictEqual(swapped, true);
      assert.strictEqual(cleared, true);
    });

    test('unknown icon names leave the element empty (marked, no SVG)', step(async () => {
      const el = document.createElement('i');
      el.className = 'fa-solid fa-definitely-not-an-icon-xyz';
      document.body.appendChild(el);

      await waitFor(() => el.dataset.omegaFa, poll);
      // Give the (null) resolution a beat to land, then check no SVG appeared.
      await new Promise((r) => setTimeout(r, 150));
      const empty = el.querySelector('svg') === null;
      el.remove();
      return empty;
    }), (value) => assert.strictEqual(value, true));
  });
});
