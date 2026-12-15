/**
 * A test run opens no outside page. A testing build opens no install page when
 * Chrome installs it; a normal `omega test` run's Chrome reaches no host but this
 * machine, so a production build's install page never reaches the brand's site,
 * here a local server on a host name of its own, while 127.0.0.1 and localhost answer.
 */
const http = require('node:http');
const assert = require('node:assert/strict');
const {
  describe, test, before, after, happensWithin, marksOf, VERB_TIMEOUT, VERB_CASE_TIMEOUT,
} = require('@omega.js/extension/test');
const { chromeMissing } = require('../../../../dist/vendor/devkit/test/browser.js');
const { omegaExtension, bundledTarget } = require('../../../lib/_omega-extension.js');
const { runVerb } = require('../../../lib/_extension-target.js');

// The run's own suite, in the scratch target.
const INNER_FILE = 'test/boot/offline.test.js';
const SETTLED = 'the install page tab settles';
const REACHED = 'a page reaches this machine by 127.0.0.1 and by localhost';

// The paths of every request a server on this machine got, each answered for any page to read.
async function recordingServer() {
  const heard = [];
  const server = http.createServer((request, response) => {
    heard.push(request.url);
    response.setHeader('Access-Control-Allow-Origin', '*');
    response.end('ok');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    heard,
    port: server.address().port,
    close: () => new Promise((resolve) => {
      server.closeAllConnections();
      server.close(resolve);
    }),
  };
}

// In the worker: every tab open at an install page.
const installTabs = () => chrome.tabs.query({}).then((tabs) => tabs.filter((tab) => (tab.url || tab.pendingUrl || '').includes('/extension/installed')));

// The scratch target's boot suite: it waits for the install tab the production build
// opens to finish loading, then has a page ask this machine at `port` by both names.
const innerSuite = (port) => `const assert = require('node:assert/strict');
const { test, extension, evaluateInWorker, callPage } = require('@omega.js/extension/test');

test(${JSON.stringify(SETTLED)}, async (t) => {
  const { id, worker } = await extension();
  const session = await worker();
  const settled = ${JSON.stringify(`(${installTabs})().then((tabs) => tabs.some((tab) => tab.status === 'complete'))`)};
  await t.waitFor(async () => assert.strictEqual(await evaluateInWorker(session, id, settled), true));
});

test(${JSON.stringify(REACHED)}, async () => {
  const { popupUrl, page } = await extension();
  const tab = await page();
  await tab.goto(popupUrl, { waitUntil: 'load' });
  const answered = await callPage(tab, (port) => Promise.all(['127.0.0.1', 'localhost']
    .map(async (host) => (await fetch(new URL('/from-' + host, 'http://' + host + ':' + port))).status)), ${port});
  assert.deepStrictEqual(answered, [200, 200]);
});
`;

describe('a testing build opens no install page', { skip: chromeMissing(__dirname) }, () => {
  let extension;
  before(async () => { extension = await omegaExtension({ url: 'https://brand.test' }); });
  after(() => extension?.close());

  test('Chrome installs a testing build whose config has brand.url, and no tab opens', async (t) => {
    const opened = await happensWithin(t, async () => {
      assert.ok((await extension.inWorker(installTabs)).length > 0);
    }, { timeout: 3000, interval: 100 });

    assert.strictEqual(opened, false);
  });
});

describe('a normal run\'s Chrome reaches no host but this machine', { skip: chromeMissing(__dirname) }, () => {
  let brandSite = null;
  let machine = null;
  let dir = null;
  let run = null;

  before(async () => {
    brandSite = await recordingServer();
    machine = await recordingServer();
    dir = await bundledTarget({
      url: `http://brand.localhost:${brandSite.port}`,
      environment: 'production',
      files: { [INNER_FILE]: innerSuite(machine.port) },
    });
  });
  before(async () => {
    run = await runVerb(dir, [INNER_FILE], { timeout: VERB_TIMEOUT });
  }, { timeout: VERB_CASE_TIMEOUT });
  after(() => Promise.all([brandSite, machine].filter(Boolean).map((server) => server.close())));

  test('a production build\'s install page opens, and the brand\'s site gets no request', () => {
    assert.strictEqual(run.timedOut, false, run.output);
    assert.ok(marksOf(run.output, INNER_FILE).includes(`✓ ${SETTLED}`), run.output);
    assert.deepStrictEqual(brandSite.heard, []);
  });

  test('a page of the extension is answered by 127.0.0.1 and by localhost', () => {
    assert.ok(marksOf(run.output, INNER_FILE).includes(`✓ ${REACHED}`), run.output);
    assert.deepStrictEqual([...machine.heard].sort(), ['/from-127.0.0.1', '/from-localhost']);
  });
});
