/**
 * Surface: a page context's notes UI (the sidepanel and the pages dashboard
 * both mount it): FormManager, omega.utilities.escapeHTML, and the messenger
 * round trip to background
 * Doc: node_modules/@omega.js/manager/docs/extension/components.md
 */
import { FormManager } from '@omega.js/client/modules/form-manager.js';
import { askBackground } from './notes.js';

/**
 * Wire the notes list, its create form and its delete buttons.
 * @param {object} options - { omega }: the page's instance.
 * @returns {Function} the loader, to redraw the list on demand.
 */
export function mountNotes({ omega }) {
  const $form = document.getElementById('notes-form');
  const $list = document.getElementById('notes-list');
  const $empty = document.getElementById('notes-empty');

  const load = async () => {
    // Once the server has said who is there: the listener below hears the saved account first
    const { authenticated, uid } = await omega.auth.getUser();

    if (!authenticated) {
      return;
    }

    const { notes } = await askBackground(omega, 'notes:list');

    // Somebody else can have signed in meanwhile. Whoever is still signing in is waited for: the
    // page can show their saved account already
    if ((await omega.auth.getUser()).uid === uid) {
      renderNotes({ omega, $list, $empty, notes });
    }
  };

  // What could not be done, told in the corner of the page
  const tell = (error) => omega.utilities.showNotification(error.message, { type: 'danger' });

  // One delegated listener serves every delete button the list ever draws
  $list.addEventListener('click', async (event) => {
    const $button = event.target.closest('[data-note-delete]');

    if (!$button) {
      return;
    }

    // Background calls on a session of its own, so each change names the person of this page
    const { uid } = omega.auth.user;

    $button.disabled = true;

    try {
      await askBackground(omega, 'notes:delete', { id: $button.dataset.noteDelete, uid });
      await load().catch(tell);
    } catch (error) {
      $button.disabled = false;
      tell(error);
    }
  });

  // FormManager owns the submit lifecycle; a throw here is the error it shows
  const form = new FormManager(omega, $form, { resetOnSuccess: true });

  form.on('submit', async ({ data }) => {
    await askBackground(omega, 'notes:create', { text: data.text, uid: omega.auth.user.uid });
    // The note is stored: a list that cannot be read now is no failed save
    await load().catch(tell);
  });

  // A signed-in user gets their list, a signed-out one an empty list (the view's
  // bindings show the sign-in prompt). A change of the same account loads nothing.
  omega.auth.listen(({ user }, last) => {
    if (last?.user.uid === user.uid) {
      return;
    }

    // The last person's list goes at once. That there are no notes is for an answer to say
    $list.replaceChildren();
    $empty.hidden = true;

    if (!user.authenticated) {
      return;
    }

    load().catch(tell);
  });

  return load;
}

/**
 * Draw a list of notes. Every stored value goes through escapeHTML: a note's
 * text is whatever its author typed.
 * @param {object} options - { omega, $list, $empty, notes }
 */
function renderNotes({ omega, $list, $empty, notes }) {
  const { escapeHTML } = omega.utilities;

  $list.innerHTML = notes.map((note) => `
    <li class="notes-list__item d-flex justify-content-between align-items-start gap-2 py-2">
      <div>
        <div class="notes-list__text">${escapeHTML(note.text)}</div>
        <small class="text-muted">${escapeHTML(new Date(note.metadata.created.timestamp).toLocaleString())}</small>
      </div>
      <button type="button" class="btn btn-sm btn-outline-danger" data-note-delete="${escapeHTML(note.id)}">Delete</button>
    </li>
  `).join('');

  $empty.hidden = notes.length > 0;
}
