// Stop and restart an extension's service worker from any page of its browser, for
// the suites that check a worker's attach across its restart.
const { callPage } = require('@omega.js/devkit/test/page-call');

// How long a stop may take to report before it fails by name.
const STOP_TIMEOUT_MS = 10000;

// Stop every worker through the real CDP domain on `page`, and see `extId`'s reported
// stopped before going on. A client still attached keeps the target listed, and a
// worker stopped mid-install restarts itself, so the domain's report is the proof.
async function stopWorker(page, extId) {
  const cdp = await page.createCDPSession();
  let timer;
  const stopped = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`the worker of ${extId} did not report stopped within ${STOP_TIMEOUT_MS}ms`)), STOP_TIMEOUT_MS);
    cdp.on('ServiceWorker.workerVersionUpdated', ({ versions }) => {
      if (versions.some((v) => v.scriptURL.startsWith(`chrome-extension://${extId}/`) && v.runningStatus === 'stopped')) resolve();
    });
  });
  // Handled here too, so a stop timing out while a command still waits is no unhandled rejection.
  stopped.catch(() => {});
  try {
    await cdp.send('ServiceWorker.enable');
    await cdp.send('ServiceWorker.stopAllWorkers');
    await stopped;
  } finally {
    clearTimeout(timer);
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
