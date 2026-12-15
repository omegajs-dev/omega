// Surface: the context menu (a file-based definition, built per right-click):
// "Save selection as note" whenever text is selected
// Doc: node_modules/@omega.js/manager/docs/desktop/context-menu.md
//
// Called by @omega.js/desktop EVERY time the user right-clicks. `menu` is the
// builder, `params` is Electron's context-menu params, `webContents` fired the
// event. This file is OPTIONAL: without it @omega.js/desktop still ships a
// working context menu.

import { sendToNotes } from '../../lib/notes.js';

export default ({ omega, menu, params, webContents }) => {
  // Start from @omega.js/desktop's default template, then customize below.
  menu.useDefaults();

  // The defaults add `copy` whenever text is selected; the note item sits
  // under it. The main window's renderer posts the note.
  if (params.selectionText) {
    menu.insertAfter('copy', {
      id: 'save-note',
      label: 'Save selection as note',
      click: () => sendToNotes(omega, 'notes:create', { text: params.selectionText }),
    });
  }

  // ───────── Examples (uncomment to use) ─────────
  // menu.remove('toggle-devtools');
  // menu.enable('paste', false);
  // if (params.linkURL) menu.insertAfter('open-link', { id: 'my-item', label: 'My item', click: () => {} });
};
