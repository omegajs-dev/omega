/**
 * heldQuit(omega, quit, fn, look): a real quit of the running app, held at its last step. Electron
 * sends `will-quit` once every window has said yes, and it would end the run with the app, so it is
 * stopped there. calledOffQuit(omega, quit, waitFor, fn): one that a window says no to. No app is
 * ever started again: Electron's own `relaunch` is counted in its place. A `boot` case's code reaches
 * the app as text, so it loads this file by its path: `<frameworkDistRoot>/../test/lib/_held-quit.js`.
 */

/**
 * @param {object} omega
 * @param {() => void} quit - Starts it, as the app does.
 * @param {(ends: object[], starts: object[]) => Promise<*>} fn - Handed each `will-quit` so far, with
 *   `isHeld`, whether the app itself had stopped that one, and what `look` saw at that moment, and
 *   each time the app asked to be started again, as what it asked with.
 * @param {() => object} [look]
 * @returns {Promise<*>} What `fn` answers. The app runs on after it, as if nobody had quit.
 */
async function heldQuit(omega, quit, fn, look = () => ({})) {
  const { app } = require('electron');
  const { relaunch } = app;
  const ends = [];
  const starts = [];
  const hold = (event) => {
    ends.push({ isHeld: event.defaultPrevented, ...look() });
    event.preventDefault();
  };
  // Behind every listener of the app's own, one that the quit itself has just added included
  const goLast = () => { app.removeListener('will-quit', hold).on('will-quit', hold); };

  app.relaunch = (options) => { starts.push(options); };
  app.on('before-quit', goLast);
  try {
    quit();
    return await fn(ends, starts);
  } finally {
    app.removeListener('before-quit', goLast).removeListener('will-quit', hold);
    app.relaunch = relaunch;
    Object.assign(omega, { _allowQuit: false, _isQuitting: false });
  }
}

/**
 * A quit that a window calls off, as one does in which a person picks "Stay".
 * @param {object} omega
 * @param {() => void} quit
 * @param {Function} waitFor - The case's own.
 * @param {(ends: object[], starts: object[]) => Promise<*>} fn - Run once the window has said no.
 * @returns {Promise<*>} What `fn` answers.
 */
async function calledOffQuit(omega, quit, waitFor, fn) {
  const { BrowserWindow } = require('electron');
  const win = new BrowserWindow({ show: false });
  let isAsked = false;
  win.on('close', (event) => {
    event.preventDefault();
    isAsked = true;
  });
  try {
    return await heldQuit(omega, quit, async (ends, starts) => {
      await waitFor(() => isAsked);
      return fn(ends, starts);
    });
  } finally {
    win.destroy();
  }
}

module.exports = { heldQuit, calledOffQuit };
