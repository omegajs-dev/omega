/**
 * Autosize the embedded variant frames of the section gallery and the component
 * gallery. It only works because the frames are same-origin. A frame that cannot
 * be measured keeps the markup's inline min-height and scrolls, never collapses.
 *
 * @param {ParentNode} [$root] - the subtree to scan
 * @returns {void}
 */
export default function autosizeShowcaseFrames($root = document) {
  const $frames = [...$root.querySelectorAll('[data-omega-showcase-frame]')];

  const fit = ($frame) => {
    try {
      const height = $frame.contentDocument.documentElement.scrollHeight;
      if (height) $frame.style.height = `${height}px`;
    } catch {
      // opaque document — leave the fallback height alone
    }
  };

  $frames.forEach(($frame) => {
    $frame.addEventListener('load', () => fit($frame));
    // Lazy frames that already loaded (bfcache, cached navigation) fire no
    // load event — measure once now too.
    fit($frame);
  });

  // Re-measure on resize: the frames are full-width, so a narrower viewport
  // reflows their content taller.
  window.addEventListener('resize', () => $frames.forEach(fit));
}
