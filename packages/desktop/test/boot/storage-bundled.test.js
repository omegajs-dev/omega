// Boot-layer proof that electron-store ships INSIDE the esbuild bundle: in a
// packaged consumer @omega.js/desktop never ships in the asar, so a runtime
// import of it is a silent no-op store. The bundle-text case is the regression
// pin. The frame is sent into the booted main process as text: no closures.

const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');

describe('storage: electron-store bundled into main.bundle.js (no runtime resolution)', () => {
  inApp('boot', ({ test, omega, appRoot, require }) => {
    test('no live import("electron-store") remains in the bundle; module source is inlined', async () => {
      const fs = require('fs');
      const path = require('path');
      const bundle = fs.readFileSync(path.join(appRoot, 'dist', 'main.bundle.js'), 'utf8');

      return {
        // A surviving dynamic import (with or without magic comments) means the bundler
        // was told to ignore it, so packaged consumers would hit the no-op fallback.
        liveImport: /import\s*\(\s*(\/\*[\s\S]*?\*\/\s*)?['"]electron-store['"]/.test(bundle),
        // Positive proof the module got inlined: 'electron-store-get-data' is a runtime
        // string literal inside electron-store's own source, so it survives minification.
        inlined: bundle.includes('electron-store-get-data'),
      };
    }, ({ liveImport, inlined }) => {
      assert.strictEqual(liveImport, false);
      assert.strictEqual(inlined, true);
    });

    test('storage is a REAL store through the bundle (not the no-op fallback)', async () => {
      const fs = require('fs');

      // The no-op fallback leaves _store null: getPath() null and get() always default.
      omega.storage.set('desktop:boot:storageProof', 'bundled');
      const readBack = omega.storage.get('desktop:boot:storageProof');

      const storePath = omega.storage.getPath();
      const facts = {
        readBack,
        storePath,
        onDisk: Boolean(storePath) && fs.existsSync(storePath),
      };

      omega.storage.delete('desktop:boot:storageProof');
      return facts;
    }, ({ readBack, storePath, onDisk }) => {
      assert.strictEqual(readBack, 'bundled');
      assert.strictEqual(Boolean(storePath), true);
      assert.strictEqual(storePath.endsWith('omega-storage.json'), true);
      assert.strictEqual(onDisk, true);
    });
  });
});
