// The scaffold's hook files load: each one under defaults/hooks loads through
// require() and devkit's defaultExport answers a function, the read the hook
// runner makes. A new scaffold hook is walked in with no edit here.

const path = require('path');
const jetpack = require('fs-jetpack');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/extension/test');
const { defaultExport } = require('../../../dist/vendor/devkit/run-consumer-hook.js');

const DEFAULTS = path.join(__dirname, '..', '..', '..', 'dist', 'defaults');
const SCAFFOLD_FOLDERS = ['hooks'];

describe('scaffold load: every extension scaffold hook is an ES module with a function default export', () => {
  test('each scaffold hook loads through require() and answers a function default export', async () => {
    for (const folder of SCAFFOLD_FOLDERS) {
      const files = jetpack.find(path.join(DEFAULTS, folder), { matching: '**/*.js' }).map((file) => path.resolve(file));
      assert.ok(files.length > (0), `${folder} holds scaffold files`);

      for (const file of files) {
        let verdict;
        try {
          verdict = typeof defaultExport(file, require(file));
        } catch (error) {
          verdict = error.message;
        }
        assert.strictEqual(verdict, 'function', path.relative(DEFAULTS, file));
      }
    }
  });
});
