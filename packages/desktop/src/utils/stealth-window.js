// stealth-window: the single stealth-surfacing recipe for test runs. Opacity 0,
// click-through and never focused; synthetic input is unaffected. Deliberately NOT
// hide()/minimize(): Chromium throttles an occluded window (rAF pauses, visibilityState
// flips), so tests would exercise a DIFFERENT runtime.
//
// show()/focus() are rerouted because a RAW window calls win.show() itself. A window
// stealthed here stays so for its lifetime: the callers ask utils/test-stealth.js first.
// Idempotent.

function applyStealth(win) {
  if (!win || win.isDestroyed()) {
    return;
  }

  win.setOpacity(0);
  win.setIgnoreMouseEvents(true);

  const showInactive = win.showInactive.bind(win);
  win.show = () => showInactive();
  win.focus = () => {};
}

module.exports = { applyStealth };
