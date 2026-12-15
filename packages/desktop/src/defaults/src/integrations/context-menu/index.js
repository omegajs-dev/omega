// Context-menu definition. Called by @omega.js/desktop EVERY time the user right-clicks.
//
// `menu` is the builder, `params` is Electron's context-menu params
// (selectionText, isEditable, linkURL, ...), `webContents` fired the event.
//
// This file is OPTIONAL: delete it and @omega.js/desktop still ships a working context menu.
// The default items with their ids, and every builder method:
// node_modules/@omega.js/manager/docs/desktop/context-menu.md

export default ({ omega, menu, params, webContents }) => {
  // Start from @omega.js/desktop's default template. Don't add anything by default: leave it
  // identical to what the framework would do without this file.
  menu.useDefaults();

  // ───────── Examples (uncomment to use) ─────────
  // menu.remove('toggle-devtools');
  // menu.enable('paste', false);
  // if (params.linkURL) menu.insertAfter('open-link', { id: 'my-item', label: 'My item', click: () => {} });
};
