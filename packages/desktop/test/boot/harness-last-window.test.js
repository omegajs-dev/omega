// The boot harness ends its run itself: a suite that closes the consumer's last
// window must not quit the app, on Windows and Linux where window-manager quits
// on `window-all-closed`. The frame is sent into the booted main process as text.

const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');

describe('the harness outlives its last window (boot)', () => {
  inApp('boot', ({ test, require }) => {
    // window-manager quits only off macOS, but omega's own logger listens on every
    // platform, so this case goes red on any machine when the removal is gone.
    test('the harness leaves no window-all-closed listener behind', () => {
      const { app } = require('electron');
      return app.listenerCount('window-all-closed');
    }, (value) => assert.strictEqual(value, 0, 'window-all-closed listeners left in the harness'));
  });
});
