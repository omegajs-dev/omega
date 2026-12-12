/**
 * Boot-layer test: the packaged background answers notes:count.
 *
 * test/build/notes-background.test.js proves the handlers; this proves they
 * survived the bundle and are registered in the real service worker. A fresh
 * test profile has no session, so the answer is the signed-out one and no API
 * call is made.
 */

const assert = require('node:assert/strict');
const { test, extension, callPage } = require('@omega.js/extension/test');

test('the packaged background answers notes:count over the messenger', async () => {
  const { popupUrl, page } = await extension();
  const tab = await page();

  // Any extension page can reach the worker: ask from the popup, the way it asks
  await tab.goto(popupUrl, { waitUntil: 'domcontentloaded' });

  const answer = await callPage(tab, () => chrome.runtime.sendMessage({
    sender: 'popup',
    destination: 'background',
    command: 'notes:count',
  }));

  assert.deepStrictEqual(answer, { ok: true, count: 0 });
});
