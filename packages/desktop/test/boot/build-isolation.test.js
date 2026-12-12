// The boot-test build never writes the project's real dist/, which `npm start`'s
// watcher owns: the run builds into `<project>/.omega/test-app` and boots that.
// The verb fingerprints `<project>/dist` before the build (`distSnapshotBefore`),
// and the booted app fingerprints it again; an untouched tree matches exactly.

const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');

describe('boot build isolation: the project dist/ is never written', () => {
  inApp('boot', ({ test, projectRoot, appRoot, frameworkDistRoot, distSnapshotBefore, require }) => {
    test('the boot build left the project\'s real dist/ byte-for-byte unchanged', async () => {
      const path = require('path');
      const distSnapshot = require(path.join(frameworkDistRoot, 'test', 'utils', 'dist-snapshot.js'));

      const before = distSnapshotBefore.split('\n').filter(Boolean);
      const after  = distSnapshot(path.join(projectRoot, 'dist')).split('\n').filter(Boolean);

      // Compare both directions so a deletion counts as a touch too, and report the
      // file names rather than two multi-megabyte fingerprints.
      const beforeSet = new Set(before);
      const afterSet  = new Set(after);
      const touched   = [...after.filter((line) => !beforeSet.has(line)), ...before.filter((line) => !afterSet.has(line))]
        .map((line) => line.split('\t')[0]);

      return [...new Set(touched)].sort().join(', ');
    }, (value) => assert.strictEqual(value, ''));

    test('the app booted from the staged test root, whose dist/ holds the build', async () => {
      const fs = require('fs');
      const path = require('path');
      const { app } = require('electron');

      return {
        appRoot,
        stagedRoot: path.join(projectRoot, '.omega', 'test-app'),
        appPath: app.getAppPath(),
        bundleBuilt: fs.existsSync(path.join(appRoot, 'dist', 'main.bundle.js')),
      };
    }, ({ appRoot: root, stagedRoot, appPath, bundleBuilt }) => {
      assert.strictEqual(root, stagedRoot);
      assert.strictEqual(appPath, root);
      assert.strictEqual(bundleBuilt, true);
    });
  });
});
