/**
 * Surface: a page module, bound to /notes by its asset key (js/pages/notes.js)
 * Doc: node_modules/@omega.js/manager/docs/web/index.md (The consumer entry)
 *
 * What it consumes, one of each: FormManager for the composer, omega.request()
 * against the backend's /notes routes (GET, POST, DELETE, its own function),
 * omega.auth.listen() to load the list once a user lands and to follow the counter
 * the backend's notes/on-create event keeps on the user document
 * (users/{uid}.notes.created), omega.bindings to publish that counter into the
 * section's data-omega-bind, and omega.jobs.watch() for the export, a background job
 * of the backend's (src/jobs/notes-export.js) that a reload finds again.
 */
import { FormManager } from '@omega.js/client/modules/form-manager.js';

export const NOTES_ROUTE = '/notes';

export default async ({ omega }) => {
  const elements = {
    $form: document.getElementById('notes-form'),
    $list: document.getElementById('notes-list'),
    $empty: document.getElementById('notes-empty'),
    $export: document.getElementById('notes-export'),
    $exportText: document.getElementById('notes-export-text'),
  };

  // What could not be done, told in the corner of the page
  const tell = (error) => omega.utilities.showNotification(error.message, { type: 'danger' });

  // One delegated listener serves every delete button the list ever renders
  elements.$list.addEventListener('click', async (event) => {
    const $button = event.target.closest('[data-note-delete]');

    if (!$button) {
      return;
    }

    $button.disabled = true;

    try {
      await omega.request(NOTES_ROUTE, { method: 'DELETE', body: { id: $button.dataset.noteDelete } });
      await loadNotes({ omega, ...elements }).catch(tell);
    } catch (error) {
      $button.disabled = false;
      tell(error);
    }
  });

  // FormManager owns the submit lifecycle (disable, spinner, error toast); a
  // throw from this handler is what it shows as the error
  const form = new FormManager(omega, elements.$form, { resetOnSuccess: true });

  form.on('submit', async ({ data }) => {
    await omega.request(NOTES_ROUTE, { method: 'POST', body: { text: data.text } });
    // The note is stored: a list that cannot be read now is no failed save
    await loadNotes({ omega, ...elements }).catch(tell);
  });

  // The export as the backend writes it, the one from before a reload included
  const notesExport = omega.jobs.watch('notes-export', (job) => {
    drawExport({ ...elements, job });

    if (job.status === 'failed') {
      tell({ message: job.error });
    }
  }, tell);

  elements.$export.addEventListener('click', async () => {
    elements.$export.disabled = true;

    try {
      await notesExport.start();
    } catch (error) {
      elements.$export.disabled = false;
      tell(error);
    }
  });

  // Every sign-in, sign-out and change of the account. The counter is a brand key on
  // the user document, bumped by the on-create trigger a moment after each POST, and
  // the account is followed live, so it arrives here by itself.
  omega.auth.listen(({ user }, last) => {
    omega.bindings.update({ notes: { created: user.notes?.created || 0 } });

    // The same person again, with a new plan say: their list stays
    if (last?.user.uid === user.uid) {
      return;
    }

    // The last person's list goes at once. That there are no notes is for an answer to say
    elements.$list.replaceChildren();
    elements.$empty.hidden = true;

    // Their export too. Before the first one is known, it is the export of whoever is here
    if (last) {
      drawExport({ ...elements, job: { status: 'failed', progress: null, result: null } });
    }

    // The auth policy already keeps a signed-out visitor off this page
    if (!user.authenticated) {
      return;
    }

    loadNotes({ omega, ...elements }).catch(tell);
  });
};

/**
 * Fetch the signed-in user's notes and draw them, unless somebody else has signed in meanwhile.
 * It asks once the server has said who is there: the listener above hears the saved account first.
 * @param {object} options - { omega, $list, $empty }
 * @returns {Promise<object[]>} the notes fetched, none with nobody signed in
 */
export async function loadNotes({ omega, $list, $empty }) {
  const { authenticated, uid } = await omega.auth.getUser();

  if (!authenticated) {
    return [];
  }

  const { notes } = await omega.request(`${NOTES_ROUTE}?limit=20`);

  // Whoever is signing in is waited for: the page can show their saved account already
  if ((await omega.auth.getUser()).uid === uid) {
    renderNotes({ omega, $list, $empty, notes });
  }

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

/**
 * Draw an export as far as it is written, with a caret behind it. A screen reader reads it
 * once it is whole.
 * @param {object} options - { $export, $exportText, job }: the button, the text, and how the job stands
 */
export function drawExport({ $export, $exportText, job: { status, progress, result } }) {
  const isWritten = !['completed', 'failed'].includes(status);
  const text = result ?? progress ?? '';

  $export.disabled = isWritten;
  $exportText.setAttribute('aria-busy', String(isWritten));
  $exportText.classList.toggle('omega-caret', isWritten);
  $exportText.textContent = text;
  $exportText.hidden = text === '';
}
