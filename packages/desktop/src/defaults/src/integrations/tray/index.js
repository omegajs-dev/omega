// Tray definition. Called by @omega.js/desktop during boot.
//
// The icon comes from config/icons/<platform>/tray.png by convention, the
// tooltip from config.app.productName.
//
// This file is OPTIONAL: delete it and @omega.js/desktop still ships a working tray.
// The default items with their ids, and every builder method:
// node_modules/@omega.js/manager/docs/desktop/tray.md

export default ({ omega, tray }) => {
  // Use @omega.js/desktop's default template + auto-resolved icon + auto-resolved tooltip.
  tray.useDefaults();

  // ───────── Examples (uncomment to use) ─────────
  // tray.icon('src/assets/icons/my-trayTemplate.png');   // macOS inverts only a `*Template.png` in dark mode
  // tray.insertAfter('open', { id: 'dashboard', label: 'Open Dashboard', click: () => omega.windows.show('dashboard') });
  // tray.remove('website');
};
