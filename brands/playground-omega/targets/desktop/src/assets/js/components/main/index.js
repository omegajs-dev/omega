/**
 * Surface: the main window's renderer (the `import` entry)
 * Doc: node_modules/@omega.js/manager/docs/desktop/ipc.md
 *
 * What it consumes, one of each: omega.request() against the backend's
 * /notes routes (its own function), FormManager for the composer, data-omega-bind for the
 * display name and the count, the .omega-signin / .omega-account classes (no
 * JS), omega.desktop.ipc (answers notes:focus and
 * notes:create from main, reports each count), omega.desktop.storage (the app
 * store, where main keeps the last count), omega.storage (the page store, the
 * settings window's notes.confirmDelete), and omega.auth.listen().
 */
import omega from '@omega.js/desktop/renderer';
import { FormManager } from '@omega.js/client/modules/form-manager.js';

const NOTES_ROUTE = '/notes';

// The GET schema's own ceiling, so one list covers every note the count shows
const LIST_LIMIT = 100;

omega.initialize()
  .then(async () => {
    const { desktop, bindings, storage, utilities, logger } = omega;
    const $form = document.getElementById('notes-form');
    const $text = document.getElementById('note-text');
    const $list = document.getElementById('notes-list');
    const $empty = document.getElementById('notes-empty');

    // The count is main's fact, kept in the app store: paint the last one now,
    // and follow every change (a report from this window, a sign-out's clear)
    const showCount = (count) => bindings.update({ notes: { count: count || 0 } });
    showCount(await desktop.storage.get('notes.count', 0));
    desktop.storage.onChange('notes.count', ({ value }) => showCount(value));

    // What could not be done, told in the corner of the window
    const tell = (error) => utilities.showNotification(error.message, { type: 'danger' });

    const load = async () => {
      // Once the server has said who is there: the listener below hears the saved account first
      const { authenticated, uid } = await omega.auth.getUser();

      if (!authenticated) {
        return;
      }

      const { notes } = await omega.request(`${NOTES_ROUTE}?limit=${LIST_LIMIT}`);

      // Somebody else can have signed in meanwhile. Whoever is still signing in is waited for: the
      // window can show their saved account already
      if ((await omega.auth.getUser()).uid === uid) {
        renderNotes({ omega, $list, $empty, notes });
        desktop.ipc.send('notes:report', { count: notes.length });
      }
    };

    const create = async (text) => {
      // Who presses, before any wait: with somebody else signed in by then nothing is sent. With
      // nobody here yet the note is for whoever is still signing in
      const { uid } = omega.auth.user;
      const { authenticated } = await omega.auth.getUser();

      if (!authenticated) {
        throw new Error('Sign in to save notes.');
      }

      await omega.request(NOTES_ROUTE, { method: 'POST', uid, body: { text } });
      // The note is stored: a list that cannot be read now is no failed save
      await load().catch(tell);
    };

    // FormManager owns the submit lifecycle; a throw here is the error it shows
    const form = new FormManager(omega, $form, { resetOnSuccess: true });
    form.on('submit', ({ data }) => create(data.text));

    // One delegated listener serves every delete button the list ever draws.
    // notes.confirmDelete is the settings window's page-store setting, on by default.
    $list.addEventListener('click', async (event) => {
      const $button = event.target.closest('[data-note-delete]');

      if (!$button) {
        return;
      }

      if (storage.get('notes.confirmDelete', true) && !window.confirm('Delete this note?')) {
        return;
      }

      $button.disabled = true;

      try {
        await omega.request(NOTES_ROUTE, { method: 'DELETE', body: { id: $button.dataset.noteDelete } });
        await load().catch(tell);
      } catch (error) {
        $button.disabled = false;
        tell(error);
      }
    });

    // Main's messages: the menu's "New note", and the context menu's
    // "Save selection as note"
    desktop.ipc.on('notes:focus', () => $text.focus());
    desktop.ipc.on('notes:create', (payload) => { create(payload?.text).catch(tell); });

    // A signed-in user gets their list; a signed-out one an empty list (the view's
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

    logger.log('Main window initialized!');
  });

/**
 * Draw a list of notes. Every stored value goes through escapeHTML: a note's
 * text is whatever its author typed.
 * @param {object} options - { omega, $list, $empty, notes }
 */
function renderNotes({ omega, $list, $empty, notes }) {
  const { escapeHTML } = omega.utilities;

  $list.innerHTML = notes.map((note) => `
    <li class="notes-list__item">
      <div>
        <div class="notes-list__text">${escapeHTML(note.text)}</div>
        <small class="notes-list__date">${escapeHTML(new Date(note.metadata.created.timestamp).toLocaleString())}</small>
      </div>
      <button type="button" class="btn btn-sm btn-outline-danger" data-note-delete="${escapeHTML(note.id)}">Delete</button>
    </li>
  `).join('');

  $empty.hidden = notes.length > 0;
}
