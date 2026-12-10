// Stop and restart an extension's service worker from any page of its browser, for
// the suites that check a worker's attach across its restart.
const { callPage } = require('@omega.js/devkit/test/page-call');

// Stop every worker through the real CDP domain on `page`, and see `extId`'s reported
// stopped before going on. A client still attached keeps the target listed, and a
// worker stopped mid-install restarts itself, so the domain's report is the proof.
async function stopWorker(ctx, page, extId) {
  const cdp = await page.createCDPSession();
  let stopped = false;
  cdp.on('ServiceWorker.workerVersionUpdated', ({ versions }) => {
    if (versions.some((v) => v.scriptURL.startsWith(`chrome-extension://${extId}/`) && v.runningStatus === 'stopped')) stopped = true;
  });
  try {
    await cdp.send('ServiceWorker.enable');
    await cdp.send('ServiceWorker.stopAllWorkers');
    await ctx.waitFor(() => stopped);
  } finally {
    await cdp.detach();
  }
}

// A real `message` sent from `pageUrl` (an extension page) restarts the worker; its
// reply waits on an attach releasing the worker, so it settles to a value either way.
async function wakeWorker(page, pageUrl, message) {
  await page.goto(pageUrl, { waitUntil: 'domcontentloaded' });
  return callPage(page, (msg) => chrome.runtime.sendMessage(msg), message)
    .catch((e) => ({ error: e.message }));
}

module.exports = { stopWorker, wakeWorker };
