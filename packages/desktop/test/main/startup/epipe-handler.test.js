const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');
describe('EPIPE handler (main)', () => {
  inApp('main', ({ test, steps }) => {
    const step = steps();

    test('EPIPE errors call process.exit(0) instead of cascading', step(() => {
      // A real exit would end the app's run: a stand-in records the code, and the real one goes back.
      const origExit = process.exit;
      let exitCode = null;
      process.exit = (code) => { exitCode = code; };
      try {
        const err = new Error('write EPIPE');
        err.code = 'EPIPE';
        process.emit('uncaughtException', err);
        return exitCode;
      } finally {
        process.exit = origExit;
      }
    }), (exitCode) => assert.strictEqual(exitCode, 0));

    test('non-EPIPE errors are logged, not silently exited', step(() => {
      // A real exit would end the app's run: a stand-in records the code, and the real one goes back.
      const origExit = process.exit;
      let exitCode = null;
      process.exit = (code) => { exitCode = code; };
      try {
        const err = new Error('something broke');
        err.code = 'ERR_SOMETHING';
        process.emit('uncaughtException', err);
        return exitCode;
      } finally {
        process.exit = origExit;
      }
    }), (exitCode) => assert.strictEqual(exitCode, null));
  });
});
