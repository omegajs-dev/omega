// Resolve the consumer app's root directory at runtime: Electron's `app.getAppPath()`, or
// `process.cwd()` outside Electron.
//
// Never use a bare `process.cwd()` for a runtime path in lib/*: in a PACKAGED app it is `/`
// or the user's home dir, and the read fails with ERR_FILE_NOT_FOUND.

module.exports = function appRoot() {
  // In main, `electron.app.getAppPath` is the right answer. In renderer/preload
  // / plain Node, `app` is undefined — fall through to cwd.
  // In renderer bundles (target: 'web'), require is not available — skip.
  if (typeof require !== 'undefined') {
    try {
      const electron = require('electron');
      if (electron?.app?.getAppPath) return electron.app.getAppPath();
    } catch (_) {}
  }
  return typeof process !== 'undefined' ? process.cwd() : '/';
};
