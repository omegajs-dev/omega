/**
 * `extension().worker()` on the run's built extension: it attaches the live
 * service worker at the call, a session a case opened is detached once that case
 * ends, an attach still pending then detaches itself and rejects, and a worker
 * gone for good rejects naming the extension (last, as it uninstalls it).
 */
const assert = require('node:assert/strict');
const {
  describe, test, steps, extension, evaluateInWorker, SPAWN_TIMEOUT,
} = require('@omega.js/extension/test');
const { stopWorker, wakeWorker } = require('../../../dist/test/utils/worker-cycle.js');

describe('a session a case opened', () => {
  const step = steps();
  let kept = null;

  test('answers its own extension id inside its case', step(async () => {
    const { id, worker } = await extension();
    kept = await worker();
    assert.strictEqual(await evaluateInWorker(kept, id, 'chrome.runtime.id'), id);
  }));

  test('is detached once that case has ended, while a fresh one still answers', step(async () => {
    const { id, worker } = await extension();
    assert.strictEqual(await evaluateInWorker(await worker(), id, 'chrome.runtime.id'), id);
    await assert.rejects(evaluateInWorker(kept, id, 'chrome.runtime.id'), /Session closed/);
  }));
});

describe('an attach that outlives its case', () => {
  const step = steps();
  let lateAttach = null;

  test('asks for a stopped worker and ends before it attaches', step(async () => {
    const { id, worker, page } = await extension();
    await stopWorker(await page(), id);
    // The case ends before this attach can answer, so it outlives its case.
    lateAttach = worker().then((session) => evaluateInWorker(session, id, 'chrome.runtime.id'), (error) => error.message);
  }));

  test('detaches its own session and rejects once the worker restarts', step(async () => {
    const { id, popupUrl, page } = await extension();
    await wakeWorker(await page(), popupUrl, { type: 'fixture:hello' });
    assert.match(await lateAttach, new RegExp(`^the worker for ${id} attached after its case ended`));
  }));
});

describe('a worker gone for good', () => {
  test('rejects naming the extension', async (t) => {
    const {
      id, popupUrl, worker, page,
    } = await extension();
    const session = await worker();
    assert.strictEqual(await evaluateInWorker(session, id, 'typeof chrome.management.uninstallSelf'), 'function');
    // The worker dies with the uninstall, so the evaluate may never answer.
    evaluateInWorker(session, id, 'chrome.management.uninstallSelf()').catch(() => {});

    // The extension is gone once its own popup fails to load.
    const tab = await page();
    await t.waitFor(() => assert.rejects(tab.goto(popupUrl, { waitUntil: 'domcontentloaded' })), { timeout: SPAWN_TIMEOUT });
    await assert.rejects(worker(), { message: `service worker for ${id} is not active` });
  });
});
