// The scaffold's hook and integration files load: each one under defaults/hooks
// and defaults/src/integrations loads through require() and devkit's
// defaultExport answers a function, the read the hook runner and the
// integration loader make. A new scaffold file is walked in with no edit here.

const path = require('path');
const jetpack = require('fs-jetpack');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/desktop/test');
const { defaultExport } = require('../../../dist/vendor/devkit/run-consumer-hook.js');

const DEFAULTS = path.join(__dirname, '..', '..', '..', 'dist', 'defaults');
const SCAFFOLD_FOLDERS = ['hooks', path.join('src', 'integrations')];

describe('scaffold load: every desktop scaffold hook and integration is an ES module with a function default export', () => {
  test('each scaffold hook and integration loads through require() and answers a function default export', async () => {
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
