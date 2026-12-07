// The main-layer harness ends its run itself: a suite that closes its last
// window must not quit the app, on Windows and Linux where window-manager
// quits on `window-all-closed`.

const defineCases = require('@omega.js/devkit/test/define-cases');

module.exports = defineCases({
  type: 'group',
  layer: 'main',
  description: 'the harness outlives its last window (main)',
  tests: [
    {
      // window-manager quits only off macOS, but omega's own logger listens on every
      // platform, so this case goes red on any machine when the removal is gone.
      name: 'the harness leaves no window-all-closed listener behind',
      run: (ctx) => {
        const { app } = require('electron');
        ctx.expect(app.listenerCount('window-all-closed'), 'window-all-closed listeners left in the harness').toBe(0);
      },
    },
  ],
});
