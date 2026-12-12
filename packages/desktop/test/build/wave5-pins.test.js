// Source pins for fixes whose behavior lives behind Electron SDK
// surfaces the build layer can't execute (contextBridge). The renderer-layer
// suite proves the HARNESS mirror; these pin the PRODUCTION sources.

const path = require('path');
const fs = require('fs');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/desktop/test');

const SRC = path.join(__dirname, '..', '..', 'dist');

describe('wave-5 source pins (desktop)', () => {
  // ipc.on hands back an unsubscribe closure over the wrapped handler:
  // ipcRenderer itself is useless across the bridge.
  test('preload ipc.on returns an unsubscribe closure over removeListener', () => {
    const source = fs.readFileSync(path.join(SRC, 'preload.js'), 'utf8');
    const ipcBlock = source.slice(source.indexOf('ipc: {'), source.indexOf('storage: {'));
    assert.ok(ipcBlock.includes('removeListener(channel, wrapped)'), `expected ${JSON.stringify(ipcBlock)} to include ${JSON.stringify('removeListener(channel, wrapped)')}`);
  });

  // main.js must release the deep-link boot queue after full init.
  test('main.js drains the deep-link boot queue via markOmegaReady()', () => {
    const source = fs.readFileSync(path.join(SRC, 'main.js'), 'utf8');
    assert.ok(source.includes('deepLink.markOmegaReady()'), `expected ${JSON.stringify(source)} to include ${JSON.stringify('deepLink.markOmegaReady()')}`);
  });
});
