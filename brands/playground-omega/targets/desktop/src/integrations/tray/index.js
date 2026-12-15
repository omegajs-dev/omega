// Surface: the tray (a file-based definition), with one live item, "Notes: N"
// Doc: node_modules/@omega.js/manager/docs/desktop/tray.md
//
// Called by @omega.js/desktop during boot. The icon comes from
// config/icons/<platform>/tray.png by convention, the tooltip from
// config.app.productName. This file is OPTIONAL: without it @omega.js/desktop
// still ships a working tray.

import { trayLabel } from '../../lib/notes.js';

export default ({ omega, tray }) => {
  // Use @omega.js/desktop's default template + auto-resolved icon + auto-resolved tooltip.
  tray.useDefaults();

  // The notes count. A function label is re-read on every refresh, and
  // src/lib/notes.js refreshes the tray each time the renderer reports a count.
  tray.insertAfter('open', {
    id: 'notes',
    label: () => trayLabel(omega),
    click: () => omega.windows.show('main'),
  });

  // ───────── Examples (uncomment to use) ─────────
  // tray.icon('src/assets/icons/my-trayTemplate.png');   // macOS inverts only a `*Template.png` in dark mode
  // tray.update('open', { label: 'Show Window' });
  // tray.remove('website');
};
