/**
 * paletteView({ omega, waitFor }): what a case in the app's main process does with the DEV panel of a
 * window. A click goes to whatever lies on top at its point, by Electron's own order of a window's
 * views, so a view in the way takes it as it would a person's. A case's code reaches the app as text,
 * so it loads this file by its path: `<frameworkDistRoot>/../test/lib/_palette-view.js`.
 */

const TAB = '.omega-devbar-tab';
const CROSS = '.omega-devbar__close';

// The panel's page, as every view of the app is loaded.
const PAGE = '/views/dev-palette/';

// A page of the app loads from disk, the account it shows over the local stack.
const PAGE_TIMEOUT = 20000;

/**
 * Run a function in a page.
 * @param {object} webContents
 * @param {Function} fn - Sent as text, so it reaches the page alone.
 * @param {...*} args - Plain JSON.
 * @returns {Promise<*>} What it answers.
 */
const run = (webContents, fn, ...args) => webContents.executeJavaScript(`(${fn})(...${JSON.stringify(args)})`, true);

/**
 * Count the clicks a page hears from now on.
 * @param {object} webContents
 * @returns {Promise<Function>} Answers the count so far.
 */
async function clicksIn(webContents) {
  await run(webContents, () => {
    window.__clicks = 0;
    window.addEventListener('click', () => { window.__clicks += 1; }, true);
  });
  return () => run(webContents, () => window.__clicks);
}

const contains = ({ x, y, width, height }, point) => point.x >= x && point.x < x + width && point.y >= y && point.y < y + height;

/**
 * @param {{omega: object, waitFor: Function}} handed - What `inApp` hands its cases.
 * @returns {object} The panel's hands, each taking the window first.
 */
function paletteView({ omega, waitFor }) {
  // The views the app has put on the window, its own page left out
  const viewsOf = (win) => win.contentView.children.filter((view) => view.webContents !== win.webContents);
  const viewOf = (win) => viewsOf(win).find((view) => view.webContents.getURL().includes(PAGE));
  const inPanel = (win, fn, ...args) => run(viewOf(win).webContents, fn, ...args);

  const drawn = (win) => waitFor(() => inPanel(win, (tab) => document.querySelector(tab) !== null, TAB), { timeout: PAGE_TIMEOUT });

  /** Put the panel on the window, and wait until its tab is drawn. */
  async function attach(win) {
    await omega.devPalette.attach(win);
    await drawn(win);
  }

  /** Load the panel's page again, as a developer does at its console, and wait until its tab is drawn. */
  async function reload(win) {
    const { webContents } = viewOf(win);
    const loaded = new Promise((resolve) => { webContents.once('did-finish-load', resolve); });
    webContents.reload();
    await loaded;
    await drawn(win);
  }

  /** Where an element of the panel is, in the window. */
  async function placeOf(win, selector) {
    const { x, y } = viewOf(win).getBounds();
    const { left, top, width, height } = await inPanel(win, (wanted) => {
      const rect = document.querySelector(wanted).getBoundingClientRect();
      return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
    }, selector);
    return { left: x + left, top: y + top, width, height, middle: { x: Math.round(x + left + width / 2), y: Math.round(y + top + height / 2) } };
  }

  /** What a click at a point of the window reaches: the last view added over it, else the window's page. */
  function topAt(win, point) {
    const view = viewsOf(win).findLast((candidate) => contains(candidate.getBounds(), point));
    if (!view) return { webContents: win.webContents, x: point.x, y: point.y };
    const { x, y } = view.getBounds();
    return { webContents: view.webContents, x: point.x - x, y: point.y - y };
  }

  /** Press and let go at a point of the window. */
  function clickAt(win, point) {
    const { webContents, x, y } = topAt(win, point);
    for (const type of ['mouseDown', 'mouseUp']) webContents.sendInputEvent({ type, x, y, button: 'left', clickCount: 1 });
  }

  /** Whether a click on the tab reaches it. */
  async function isTabOnTop(win) {
    const { middle } = await placeOf(win, TAB);
    return topAt(win, middle).webContents === viewOf(win).webContents;
  }

  const isOpen = (win) => viewOf(win).getBounds().height === win.getContentSize()[1];

  /** Click the tab, and wait until the panel stands still in a view as high as the window. */
  async function open(win) {
    if (!isOpen(win)) clickAt(win, (await placeOf(win, TAB)).middle);
    await waitFor(() => isOpen(win));
    await inPanel(win, () => Promise.all(document.querySelector('.omega-devbar').getAnimations().map(({ finished }) => finished)).then(() => {}));
  }

  /** Click the panel's button with this text, once it is on screen. */
  async function press(win, label) {
    await waitFor(() => inPanel(win, (text) => {
      document.querySelector('[data-pressed]')?.removeAttribute('data-pressed');
      const $button = [...document.querySelectorAll('.omega-devbar button')].find(({ textContent }) => textContent === text);
      if (!$button?.checkVisibility()) return false;
      $button.dataset.pressed = '';
      $button.scrollIntoView({ block: 'nearest' });
      return true;
    }, label), { timeout: PAGE_TIMEOUT });
    clickAt(win, (await placeOf(win, '[data-pressed]')).middle);
  }

  return {
    attach,
    reload,
    viewsOf,
    viewOf,
    placeOf,
    clickAt,
    isTabOnTop,
    open,
    press,
    tab: (win) => placeOf(win, TAB),
    pressCross: async (win) => clickAt(win, (await placeOf(win, CROSS)).middle),
    pressEscape(win) {
      for (const type of ['keyDown', 'keyUp']) viewOf(win).webContents.sendInputEvent({ type, keyCode: 'Escape' });
    },
    /** Who is signed in, as the panel says it, once that is `wanted`, or as it stands when it never comes to that. */
    async whoIs(win, wanted) {
      const who = () => inPanel(win, () => document.querySelector('.omega-devbar__who').textContent);
      await waitFor(async () => (await who()) === wanted, { timeout: PAGE_TIMEOUT }).catch(() => {});
      return who();
    },
    /** The window's size, the view's place in it and the panel's place in the view. */
    async measure(win) {
      const [width, height] = win.getContentSize();
      const panel = await inPanel(win, () => {
        const { left, top, right, bottom } = document.querySelector('.omega-devbar').getBoundingClientRect();
        return { left, top, right, bottom };
      });
      return { window: { width, height }, view: viewOf(win).getBounds(), panel };
    },
  };
}

module.exports = { paletteView, clicksIn, run };
