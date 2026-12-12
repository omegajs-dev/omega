// Boot-layer test for extension().worker(): it attaches the LIVE service worker at
// the moment a case asks, so a worker stopped and restarted earlier in the run
// still answers instead of leaving the case on a stale handle.

const assert = require('node:assert/strict');
const {
  describe, test, extension, evaluateInWorker, fixtureOnly,
} = require('@omega.js/extension/test');
const { stopWorker, wakeWorker } = require('../../dist/test/utils/worker-cycle.js');

describe('ctx.extension.worker() attaches the live service worker', () => {
  // The wake message is the fixture's own handler.
  test('a worker stopped and restarted before the call answers its own extension id', { skip: fixtureOnly() }, async () => {
    const {
      id, popupUrl, worker, page,
    } = await extension();
    const tab = await page();
    await stopWorker(tab, id);
    const hello = wakeWorker(tab, popupUrl, { type: 'fixture:hello' });

    const session = await worker();
    assert.strictEqual(await evaluateInWorker(session, id, 'chrome.runtime.id'), id);
    assert.strictEqual((await hello).ok, true);
  });

  test('evaluateInWorker answers a promise-valued expression by its awaited value', async () => {
    const { id, worker } = await extension();
    const session = await worker();
    const key = `live-worker-${Date.now()}`;
    const read = `chrome.storage.local.set({ '${key}': { n: 1 } }).then(() => chrome.storage.local.get('${key}'))`;
    assert.deepStrictEqual(await evaluateInWorker(session, id, read), { [key]: { n: 1 } });
  });
});
