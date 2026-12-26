/**
 * identity-paint: the early script that draws a page from the copy of the signed-in person
 * the browser keeps (`auth` in omega.storage). The auth module writes that copy, in the
 * shape of @omega.js/account's savedAccount(), whose names are those of the page's bindings.
 *
 * @omega.js/web prints the source of `paintIdentity` into every page's head, since a request
 * there is the wait it takes away, so that function uses nothing from outside itself. The
 * forms it fills: docs/client/bindings.md.
 */

/**
 * Fill in the saved person while the browser reads the page, each part before it is first
 * drawn. It ends when the page has been read, so it never writes over the main script.
 * @param {Window} win - the page's window, its head still being read
 */
function paintIdentity(win) {
  const { document: doc } = win;
  let person;

  // Held back by a host until the page was read: its parts are the main script's by then
  if (doc.readyState !== 'loading') {
    return;
  }

  try {
    const { authenticated, email, profile } = JSON.parse(win.localStorage.getItem('_manager')).auth.user;
    // As text, which a page holds: a saved number would differ from it at every look
    person = authenticated && { email: `${email ?? ''}`, name: `${profile.displayName ?? ''}`, picture: profile.photoURL };
  } catch (error) {
    // No copy, one that cannot be read, or no storage: the main script fills the page
  }

  if (!person) {
    return;
  }

  // Each binding it knows, with what that writes: the text or an attribute, null to take it off
  const forms = new Map([
    ['@show auth.user.authenticated', ['hidden', null]],
    ['@hide !auth.user.authenticated', ['hidden', null]],
    ['@hide auth.user.authenticated', ['hidden', '']],
    ['@show !auth.user.authenticated', ['hidden', '']],
    ['@text auth.user.email', ['text', person.email]],
    ['auth.user.email', ['text', person.email]],
    ['@text auth.user.profile.displayName', ['text', person.name]],
    ['auth.user.profile.displayName', ['text', person.name]],
    ['@value auth.user.email', ['value', person.email]],
  ]);

  if (/^https?:\/\//i.test(person.picture)) {
    forms.set('@attr src auth.user.profile.photoURL', ['src', person.picture]);
  }

  // Only what differs is written: a write wakes the watcher again
  const write = (element, name, value) => {
    if (name === 'text') {
      if (element.textContent !== value) { element.textContent = value; }
    } else if (value === null) {
      element.removeAttribute(name);
    } else if (element.getAttribute(name) !== value) {
      element.setAttribute(name, value);
    }
  };

  const paint = () => doc.querySelectorAll('[data-omega-bind]').forEach((element) => {
    const pieces = element.getAttribute('data-omega-bind').split(',').map((piece) => piece.trim());
    const known = pieces.filter((piece) => forms.has(piece)).map((piece) => forms.get(piece));

    // Of two that write the same thing the last one holds, as in the main script
    new Map(known).forEach((value, name) => write(element, name, value));

    // A part that is only shown keeps its skeleton while its value waits for the main script
    if (known.length && (known.length === pieces.length || known.some(([name]) => name !== 'hidden'))) {
      element.classList.remove('omega-binding-skeleton');
    }
  });

  // Text too: an element cut in two gets the rest of its placeholder behind the value
  const observer = new win.MutationObserver(paint);
  observer.observe(doc, { childList: true, characterData: true, subtree: true });

  // The page turns `interactive` before its first module script, and DOMContentLoaded follows the last
  doc.addEventListener('readystatechange', () => {
    paint();
    observer.disconnect();
  }, { once: true });
}

export { paintIdentity };
