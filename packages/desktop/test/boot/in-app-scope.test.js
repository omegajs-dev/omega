// The boot frame is sent into the booted app's main process as text: a case reaches
// what the frame hands it (the booted instance, the run's roots, the dist snapshot
// and `require`), never a name of this file.

const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');

const FILE_NAME = 'declared by the file';

describe('boot frame scope', () => {
  inApp('boot', ({ test, omega, projectRoot, appRoot, frameworkDistRoot, distSnapshotBefore, require }) => {
    test('a name the file declares outside fn is unreachable in the app', () => typeof FILE_NAME, (value) => {
      assert.equal(value, 'undefined');
    });

    test('the frame hands the booted instance, the run\'s roots, the dist snapshot and require', () => ({
      initialized: omega._initialized,
      projectRoot: typeof projectRoot,
      appRoot: typeof appRoot,
      frameworkDistRoot: typeof frameworkDistRoot,
      distSnapshotBefore: typeof distSnapshotBefore,
      electron: typeof require('electron').app.getAppPath,
    }), (value) => {
      assert.deepEqual(value, {
        initialized: true,
        projectRoot: 'string',
        appRoot: 'string',
        frameworkDistRoot: 'string',
        distSnapshotBefore: 'string',
        electron: 'function',
      });
    });
  });
});
