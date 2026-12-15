// Application menu definition. Called by @omega.js/desktop during boot.
//
// `menu` is the builder, `defaults` the platform-aware default template (an
// array you can mutate if needed).
//
// This file is OPTIONAL: delete it and @omega.js/desktop still ships a working application menu.
// The default items with their id paths, and every builder method:
// node_modules/@omega.js/manager/docs/desktop/menu.md

export default ({ omega, menu, defaults }) => {
  // Start from the platform-appropriate default template. Don't add anything
  // by default: leave it identical to what the framework would do without
  // this file. Add your own customizations below.
  menu.useDefaults();

  // ───────── Examples (uncomment to use) ─────────
  // menu.show(process.platform === 'darwin' ? 'main/preferences' : 'file/preferences');   // ships hidden
  // menu.menu('Tools', [{ id: 'tools/sync', label: 'Sync Now', click: () => {} }]);
  // menu.remove('view/reload');
};
