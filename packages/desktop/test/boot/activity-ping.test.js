// Boot-layer activity ping: the preload of a window on the app's built main view
// tells main's auto-updater the user is active, so an update installs only while
// they are idle. A key pressed on the page must reach the updater through IPC.

const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');

describe('activity ping: a page\'s input reaches the auto-updater (real bundle)', () => {
  inApp('boot', ({ test, omega, waitFor }) => {
    test('a keydown on a fresh window\'s page moves the updater\'s last activity off zero', async () => {
      const win = await omega.windows.create('activity-ping', { view: 'main', show: false, persistBounds: false });
      try {
        const read = (source) => win.webContents.executeJavaScript(source);
        await waitFor(() => read("document.readyState === 'complete'"));
        omega.autoUpdater._lastActivityAt = 0;
        await read("document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true })), true");
        await waitFor(() => omega.autoUpdater._lastActivityAt > 0);
        return omega.autoUpdater._lastActivityAt;
      } finally {
        win.destroy();
      }
    }, (lastActivityAt) => assert.ok(lastActivityAt > 0, `last activity ${lastActivityAt}`));
  });
});
