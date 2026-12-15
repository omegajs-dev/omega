// Surface: the application menu (a file-based definition): a "Notes" menu, and
// the Preferences item opening the settings window
// Doc: node_modules/@omega.js/manager/docs/desktop/menu.md
//
// Called by @omega.js/desktop during boot. `menu` is the builder, `defaults` the
// platform-aware default template (an array you can mutate if needed). This file
// is OPTIONAL: without it @omega.js/desktop still ships a working application menu.

import { sendToNotes } from '../../lib/notes.js';

export default ({ omega, menu, defaults }) => {
  // Start from the platform-appropriate default template, then customize below.
  menu.useDefaults();

  // "New note" brings the main window forward and focuses its composer
  menu.menu('Notes', [
    { id: 'notes/new', label: 'New note', accelerator: 'CommandOrControl+N', click: () => sendToNotes(omega, 'notes:focus') },
  ]);

  // Preferences ships hidden; this app has a settings window, so show it.
  // create() is single-instance: a second click focuses the open window.
  const preferences = process.platform === 'darwin' ? 'main/preferences' : 'file/preferences';
  menu.show(preferences);
  menu.update(preferences, { click: () => omega.windows.create('settings') });

  // ───────── Examples (uncomment to use) ─────────
  // menu.update('main/check-for-updates', { label: 'Get Latest Version' });
  // menu.menu('Tools', [{ id: 'tools/sync', label: 'Sync Now', click: () => {} }]);
  // menu.remove('view/reload');
};
