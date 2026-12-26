/**
 * Surface: a page module, bound to /notes by its asset key (js/pages/notes.js)
 * Doc: node_modules/@omega.js/manager/docs/web/index.md (The consumer entry)
 *
 * What it consumes, one of each: FormManager for the composer, omega.request()
 * against the backend's /notes routes (GET, POST, DELETE, its own function),
 * omega.auth.listen() to load the list once a user lands and to follow the counter
 * the backend's notes/on-create event keeps on the user document
 * (users/{uid}.notes.created), and omega.bindings to publish that counter into
 * the section's data-omega-bind.
 */
import { FormManager } from '@omega.js/client/modules/form-manager.js';

export const NOTES_ROUTE = '/notes';

export default async ({ omega }) => {
  const elements = {
    $form: document.getElementById('notes-form'),
    $list: document.getElementById('notes-list'),
    $empty: document.getElementById('notes-empty'),
  };
  // Whose notes are on the page: null for nobody, undefined before the first state
  let shownFor;

  // One delegated listener serves every delete button the list ever renders
  elements.$list.addEventListener('click', async (event) => {
    const $button = event.target.closest('[data-note-delete]');

    if (!$button) {
      return;
    }

    $button.disabled = true;

    try {
      await omega.request(NOTES_ROUTE, { method: 'DELETE', body: { id: $button.dataset.noteDelete } });
      await loadNotes({ omega, ...elements });
    } catch (error) {
      $button.disabled = false;
      omega.utilities.showNotification(error.message, { type: 'danger' });
    }
  });

  // FormManager owns the submit lifecycle (disable, spinner, error toast); a
  // throw from this handler is what it shows as the error
  const form = new FormManager(omega, elements.$form, { resetOnSuccess: true, warnOnUnsavedChanges: false });

  form.on('submit', async ({ data }) => {
    await omega.request(NOTES_ROUTE, { method: 'POST', body: { text: data.text } });
    await loadNotes({ omega, ...elements });
  });

  // Every sign-in, sign-out and change of the account. The counter is a brand key on
  // the user document, bumped by the on-create trigger a moment after each POST, and
  // the account is followed live, so it arrives here by itself.
  omega.auth.listen(({ user }) => {
    omega.bindings.update({ notes: { created: user.notes?.created || 0 } });

    // The list is loaded once for each person, not at each change of their account
    if (user.uid === shownFor) {
      return;
    }

    shownFor = user.uid;

    // The auth policy already keeps a signed-out visitor off this page, so this
    // only clears what a sign-out mid-session leaves behind
    if (!user.authenticated) {
      renderNotes({ omega, ...elements, notes: [] });
      return;
    }

    loadNotes({ omega, ...elements })
      .catch((error) => omega.utilities.showNotification(error.message, { type: 'danger' }));
  });
};

/**
 * Fetch the signed-in user's notes and draw them.
 * @param {object} options - { omega, $list, $empty }
 * @returns {Promise<object[]>} the notes drawn
 */
export async function loadNotes({ omega, $list, $empty }) {
  const response = await omega.request(`${NOTES_ROUTE}?limit=20`);
  const notes = response.notes;

  renderNotes({ omega, $list, $empty, notes });

  return notes;
}

/**
 * Draw a list of notes. Every stored value goes through escapeHTML: a note's
 * text is whatever its author typed.
 * @param {object} options - { omega, $list, $empty, notes }
 */
export function renderNotes({ omega, $list, $empty, notes }) {
  const { escapeHTML } = omega.utilities;

  $list.innerHTML = notes.map((note) => `
    <li class="notes-list__item">
      <div>
        <span class="notes-list__text">${escapeHTML(note.text)}</span>
        <small class="notes-list__date">${escapeHTML(new Date(note.metadata.created.timestamp).toLocaleString())}</small>
      </div>
      <button type="button" class="btn btn-sm btn-outline-adaptive" data-note-delete="${escapeHTML(note.id)}">Delete</button>
    </li>
  `).join('');

  $empty.hidden = notes.length > 0;
}
