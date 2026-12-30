/**
 * appearance: the ONE rule for the look of a page. The top element carries `data-bs-theme`,
 * `light` or `dark`, and every style reads that mark.
 *
 * Web, desktop and extension all run these functions. @omega.js/web also prints the source
 * of all three into every page's head, since a request there is the white flash it prevents,
 * so the functions read `APPEARANCES` and nothing else from outside themselves.
 */

// What a person or a brand can name, in the order a switcher goes through them
const APPEARANCES = ['dark', 'light', 'system'];

/**
 * The choice: what the person chose, else what the brand named, else `system`.
 * @param {string} [chosen] - the person's saved choice; a word that is no mode counts as none
 * @param {string} [named] - the brand's `theme.appearance`
 * @returns {string} `dark`, `light` or `system`
 */
function pickAppearance(chosen, named) {
  return [chosen, named].find((mode) => APPEARANCES.includes(mode)) || 'system';
}

/**
 * The look: mark the page `light` or `dark` now, and again at each change of the computer's
 * setting. The mark is written only when it changes, so whoever watches it hears each change once.
 * @param {Window} win - the page's window
 * @param {() => (string|null)} mode - answers one of APPEARANCES, asked at every paint so a later choice
 *   counts, or nothing to leave the page alone, which may have no top element yet
 * @param {Function} [painted] - runs after each paint
 * @returns {Function} paints now
 */
function followAppearance(win, mode, painted = () => {}) {
  const dark = win.matchMedia('(prefers-color-scheme: dark)');
  const paint = () => {
    const named = mode();
    if (!named) {
      return;
    }

    const root = win.document.documentElement;
    const look = named === 'system' ? (dark.matches ? 'dark' : 'light') : named;

    if (root.getAttribute('data-bs-theme') !== look) {
      root.setAttribute('data-bs-theme', look);
    }
    painted();
  };

  paint();
  dark.addEventListener('change', paint);

  return paint;
}

export { APPEARANCES, pickAppearance, followAppearance };
