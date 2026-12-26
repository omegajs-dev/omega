// The dev palette's core, what every target with pages has: the yellow DEV pull-tab on the
// right edge, and its panel with who is signed in, on which plan, "Switch account", "Sign out"
// and the registered sections. The website adds its own (dev-palette.js). Development only:
// the styles are injected here, so the palette costs production nothing.
//
// Pages add their own controls through the registry (dev-sections.js): whatever is
// registered by the time you OPEN the panel renders after the target's own sections, or
// inside a built-in section when it reuses its id.

// Libraries
import { STYLES } from '__main_assets__/js/core/dev-palette-styles.js';
import { getDevSections } from '__main_assets__/js/core/dev-sections.js';

// Font Awesome Free "flask" (fontawesome.com/license/free, CC BY 4.0),
// inlined verbatim: the palette injects before the icon watcher can reach it
const FLASK_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 448 512" width="20" height="20" fill="currentColor" aria-hidden="true"><path d="M288 0L128 0C110.3 0 96 14.3 96 32s14.3 32 32 32L128 215.5 7.5 426.3C2.6 435 0 444.7 0 454.7 0 486.4 25.6 512 57.3 512l333.4 0c31.6 0 57.3-25.6 57.3-57.3 0-10-2.6-19.8-7.5-28.4L320 215.5 320 64c17.7 0 32-14.3 32-32S337.7 0 320 0L288 0zM192 215.5l0-151.5 64 0 0 151.5c0 11.1 2.9 22.1 8.4 31.8l41.6 72.7-164 0 41.6-72.7c5.5-9.7 8.4-20.6 8.4-31.8z"/></svg>';

/**
 * One button of the account part, as wide as the panel.
 * @param {Document} doc
 * @param {string} label
 * @param {string} [trigger] - the class of a click trigger (`omega.triggers`): it IS the
 *   wiring, so the palette can never drift from what the same button of a page does.
 * @returns {HTMLButtonElement}
 */
export function devButton(doc, label, trigger = '') {
  const button = doc.createElement('button');
  button.type = 'button';
  button.className = `omega-devbar__btn ${trigger}`.trim();
  button.textContent = label;
  button.style.marginTop = '0.375rem';
  button.style.width = '100%';
  return button;
}

/**
 * One panel section: heading + node. The wrap spaces its children with a gap rather
 * than the heading carrying a bottom margin, because a section can hold more than one
 * node once a page merges its own controls in.
 * @param {Document} doc
 * @param {string} id - what a page registers under to merge into it.
 * @param {string} title
 * @param {Node} node
 * @returns {HTMLElement}
 */
export function devSection(doc, id, title, node) {
  const wrap = doc.createElement('div');
  wrap.className = 'omega-devbar__section';
  wrap.dataset.section = id;
  const heading = doc.createElement('div');
  heading.className = 'omega-devbar__label';
  heading.textContent = title;
  wrap.append(heading, node);
  return wrap;
}

/**
 * Put the palette on the page. A page that carries one already keeps it.
 * @param {object} omega - the page's runtime instance.
 * @param {object} [options]
 * @param {function(HTMLElement): Node[]} [options.buildAccount] - what stands under "Switch
 *   account", above "Sign out", given the panel once it is on the page. Left out, it is a
 *   button that runs the app's own sign-in, its `signin` trigger.
 * @param {Array<object>} [options.sections] - the target's own, `{ id, title, buildNode }` each.
 *   `buildNode(doc)` runs with the panel and again at each open, so what it reads is live.
 *   `last: true` puts a section below the registered ones.
 * @param {string} [options.styles] - the target's own CSS, after the palette's.
 */
export function createDevPalette(omega, { buildAccount, sections = [], styles = '' } = {}) {
  const doc = document;
  if (doc.querySelector('.omega-devbar-tab')) {
    return; // idempotent
  }

  const style = doc.createElement('style');
  style.textContent = `${STYLES}${styles}`;
  doc.head.appendChild(style);

  // The pull tab: the flask, not a text label
  const tab = doc.createElement('button');
  tab.type = 'button';
  tab.className = 'omega-devbar-tab';
  tab.innerHTML = FLASK_SVG;
  tab.setAttribute('aria-label', 'Open the dev palette');
  tab.title = 'Dev palette';

  // The panel
  const panel = doc.createElement('aside');
  panel.className = 'omega-devbar';
  panel.setAttribute('aria-label', 'Dev palette');

  const head = doc.createElement('div');
  head.className = 'omega-devbar__head';
  const badge = doc.createElement('span');
  badge.className = 'omega-devbar__badge';
  badge.textContent = 'DEV';
  const title = doc.createElement('span');
  title.className = 'omega-devbar__title';
  title.textContent = 'Palette';
  const close = doc.createElement('button');
  close.type = 'button';
  close.className = 'omega-devbar__close';
  close.textContent = '✕';
  close.setAttribute('aria-label', 'Close the dev palette');
  head.append(badge, title, close);

  // Who am I. The identity has a node of its own: a target may say more beside it.
  const who = doc.createElement('div');
  who.className = 'omega-devbar__who';
  const identity = doc.createElement('span');
  identity.textContent = 'Checking auth…';
  who.append(identity);

  const signOut = devButton(doc, 'Sign out', 'omega-signout');

  // The target's own sections, each with the node it shows now
  const own = sections.map((entry) => ({ ...entry, node: entry.buildNode(doc) }));
  const placeOwn = (last) => own
    .filter((entry) => Boolean(entry.last) === last)
    .map((entry) => devSection(doc, entry.id, entry.title, entry.node));

  const refreshOwn = () => {
    own.forEach((entry) => {
      const node = entry.buildNode(doc);
      if (node !== entry.node) {
        entry.node.replaceWith(node);
        entry.node = node;
      }
    });
  };

  // Where a registered section that matches no built-in lands
  const extras = doc.createElement('div');
  extras.className = 'omega-devbar__extras';

  panel.append(
    head,
    devSection(doc, 'auth', 'Signed in as', who),
    signOut,
    ...placeOwn(false),
    extras,
    ...placeOwn(true),
  );

  // Page-scoped sections are built on OPEN, not at boot: a page module
  // loads on its own schedule, and the palette must pick up whatever has
  // registered by the time you actually look. Once each: reopening the panel
  // must not stack duplicates.
  const rendered = new Set();
  const renderDevSections = () => {
    getDevSections().forEach((entry) => {
      if (rendered.has(entry.id)) {
        return;
      }
      rendered.add(entry.id);

      // One of the panel's own by this id takes the node in, rather than a second heading
      const node = entry.buildNode(doc);
      const host = panel.querySelector(`[data-section="${CSS.escape(entry.id)}"]`);
      if (host) {
        host.append(node);
      } else {
        extras.append(devSection(doc, entry.id, entry.title, node));
      }
    });
  };

  const setOpen = (open) => {
    panel.dataset.open = String(open);
    tab.style.display = open ? 'none' : '';

    if (open) {
      refreshOwn();
      renderDevSections();
    }
  };
  tab.addEventListener('click', () => setOpen(true));
  close.addEventListener('click', () => setOpen(false));
  doc.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && panel.dataset.open === 'true') {
      setOpen(false);
    }
  });

  doc.body.append(tab, panel);
  signOut.before(...(buildAccount ? buildAccount(panel) : [devButton(doc, 'Switch account', 'omega-signin')]));

  // Live auth readout
  omega.auth.listen({}, () => {
    const { email, plan } = omega.auth.user;
    identity.textContent = email ? `${email} · ${plan}` : 'Signed out';
  });
}
