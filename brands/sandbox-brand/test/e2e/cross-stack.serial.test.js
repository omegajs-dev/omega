/**
 * Cross-stack e2e for the sandbox brand: the brand's own suite, run by the
 * brand-root `omega test` walk.
 *
 * Infrastructure is the shared harness from @omega.js/manager/test: the backend
 * emulator with its seeded personas and the web target's real dev server, both on
 * test ports, and the browser (resolved from this brand root, which is why nothing
 * here installs puppeteer). This file is only the brand-specific cases.
 * A CI run or OMEGA_SKIP_E2E=1 skips it (e2eSkipReason).
 */
const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const path = require('path');
const {
  describe, test, before, after, steps, E2eHarness, callPage, e2eSkipReason, E2E_CASE_TIMEOUT,
} = require('@omega.js/manager/test');

const BRAND_ROOT = path.join(__dirname, '..', '..');
// The page whose module carries the `window.__omega` hooks these cases drive
const LANE_PATH = '/e2e';
const DOC_CREATE_TIMEOUT = 90000;
const WEBHOOK_TIMEOUT = 30000;
const REBUILD_TIMEOUT = 120000;

const EMAIL = `e2e-${Date.now()}@sandbox-brand.example.com`;
const PASSWORD = 'sandbox-password-123';
// Seeded persona credentials (personas seed during emulator boot): every
// persona shares the deterministic password from @omega.js/backend's
// test-accounts.js; the domain comes from the brand's contact email.
const PERSONA_EMAIL = '_test.basic@sandbox-brand.example.com';
const PERSONA_UID = '_test-basic';
const PERSONA_PASSWORD = 'omega-test-password';
const ADMIN_EMAIL = '_test.admin@sandbox-brand.example.com';

// The picture of the post an admin makes: a PNG of one pixel
const PICTURE = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

// Poll authState() until check(state) holds, on the case's own `t.waitFor`.
// The user is re-read from the user doc each call, which is how the driver
// observes webhook-trigger writes landing. A User serializes to its document
// only, so the getters are read in the browser.
async function waitForAuthState(t, page, check, label) {
  let last = null;
  await t.waitFor(async () => {
    last = await callPage(page, () => window.__omega.authState().then((s) => ({
      status: s.user.subscription.status,
      productId: s.user.subscription.product.id,
      provider: s.user.subscription.payment.provider,
      cancellationPending: s.user.subscription.cancellation.pending,
      plan: s.user.plan,
      active: s.user.active,
      cancelling: s.user.cancelling,
    })));
    assert.ok(check(last), `${label} (last: ${JSON.stringify(last)})`);
  }, { timeout: WEBHOOK_TIMEOUT, interval: 1000 });
  return last;
}

describe('Sandbox brand cross-stack e2e', { skip: e2eSkipReason(process.env) }, () => {
  const state = {};
  const step = steps();
  // Each case is one step of the signed-in flow: a failed one skips the rest.
  const flow = (name, fn) => test(name, { timeout: E2E_CASE_TIMEOUT }, step(fn));

  before(async () => {
    console.log(`  user: ${EMAIL}`);

    state.harness = new E2eHarness(BRAND_ROOT);
    await state.harness.boot();

    const browser = await state.harness.launchBrowser();
    state.page = await browser.newPage();
    // Console capture + the resolved emulator port map (the fallback channel
    // for anything the dev server's own page chrome does not carry)
    await state.harness.preparePage(state.page);
  });

  after(async () => {
    // A `before` that threw before the harness existed leaves nothing to stop.
    if (state.harness) await state.harness.teardown();
  });

  flow('page boots @omega.js/client against the emulators', async () => {
    const { harness, page } = state;
    // The suite's page is a REAL @omega.js/web page served by the real
    // `omega dev` (mkcert HTTPS); its module hangs the hooks below off the
    // client the framework boots (targets/web/src/assets/js/pages/e2e/index.js).
    await page.goto(`${harness.siteUrl}${LANE_PATH}`, { waitUntil: 'load' });
    // A client that fails to boot never flips isReady; the boot's own
    // `Page module error:` line in page.log is the diagnosis
    await page.waitForFunction('window.__omega && window.__omega.isReady', { timeout: 30000 });
    // Auth connects at boot; Firestore connects inside its loader, on first use
    if (!harness.pageConsole.some((line) => line.includes('[@omega.js/client:firebase] Connecting the auth emulator'))) {
      throw new Error('client did not auto-connect to the emulators (dev mode must connect with zero flags: check [@omega.js/client:firebase] lines in page.log)');
    }
  });

  flow('the chart helper draws all four chart types as SVG marks', async () => {
    // Node compiles a chart SCENE, but only a real browser lays a host out,
    // measures its guides and paints it. Here it does.
    const result = await callPage(state.page, () => window.__omega.drawCharts());
    if (!result.loaded) {
      throw new Error('@tanstack/charts never loaded: the lazy chunk did not arrive');
    }
    const blank = Object.entries(result.drew).filter(([, chart]) => !chart.built || chart.marks === 0);
    if (blank.length) {
      throw new Error(`chart(s) drew no SVG marks: ${JSON.stringify(Object.fromEntries(blank))}`);
    }
    console.log(`      ${Object.entries(result.drew).map(([name, chart]) => `${name} (${chart.marks} marks)`).join(', ')}`);
  });

  flow('seeded persona signs in with the known password', async () => {
    const { page } = state;
    // The manual-dev DX, proven in a real browser: the emulator seeded
    // personas during boot, so email + TEST_ACCOUNT_PASSWORD just works.
    const personaUid = await callPage(
      page,
      (email, password) => window.__omega.signIn(email, password),
      PERSONA_EMAIL, PERSONA_PASSWORD,
    );
    if (personaUid !== PERSONA_UID) {
      throw new Error(`persona uid mismatch: ${personaUid} !== ${PERSONA_UID}`);
    }
    await callPage(page, () => window.__omega.signOut());
    console.log(`      ${PERSONA_EMAIL}`);
  });

  flow('signup creates the auth user', async () => {
    state.uid = await callPage(
      state.page,
      (email, password) => window.__omega.signUp(email, password),
      EMAIL, PASSWORD,
    );
    if (!state.uid) {
      throw new Error('signup returned no uid');
    }
    console.log(`      uid: ${state.uid}`);
  });

  flow('@omega.js/backend auth onCreate creates the Firestore user doc', async (t) => {
    const { page, uid } = state;
    let last = null;
    await t.waitFor(async () => {
      last = await callPage(page, () => window.__omega.authState().then((s) => ({
        uid: s.user.auth.uid,
        clientId: s.user.api.clientId,
      })));
      assert.ok(last.clientId, `the user doc was created (last state: ${JSON.stringify(last)})`);
    }, { timeout: DOC_CREATE_TIMEOUT, interval: 1500 });
    assert.strictEqual(last.uid, uid, 'the user doc carries the signed-up uid');
    console.log(`      api.clientId: ${last.clientId}`);
  });

  flow('sign out', async () => {
    const { page } = state;
    await callPage(page, () => window.__omega.signOut());
    const authenticated = await page.evaluate(() => window.__omega.currentUser().authenticated);
    if (authenticated) {
      throw new Error('currentUser still set after signOut');
    }
  });

  flow('sign in via @omega.js/client', async () => {
    const signedInUid = await callPage(
      state.page,
      (email, password) => window.__omega.signIn(email, password),
      EMAIL, PASSWORD,
    );
    if (signedInUid !== state.uid) {
      throw new Error(`signin uid mismatch: ${signedInUid} !== ${state.uid}`);
    }
  });

  flow('session persists across reload', async () => {
    const { page, uid } = state;
    await page.reload({ waitUntil: 'load' });
    await page.waitForFunction('window.__omega && window.__omega.isReady', { timeout: 30000 });
    const restored = await callPage(page, () => window.__omega.authState().then((s) => ({
      uid: s.user.uid,
      clientId: s.user.api.clientId,
    })));
    if (restored.uid !== uid) {
      throw new Error(`restored session uid mismatch: ${JSON.stringify(restored)}`);
    }
    if (!restored.clientId) {
      throw new Error('account doc not readable after reload');
    }
  });

  flow('subscription resolves for a fresh user', async () => {
    const resolved = await callPage(state.page, () => window.__omega.authState().then((s) => ({
      email: s.user.auth.email,
      plan: s.user.plan,
      active: s.user.active,
      everPaid: s.user.everPaid,
    })));
    if (resolved.email !== EMAIL || resolved.plan !== 'basic' || resolved.active !== false || resolved.everPaid !== false) {
      throw new Error(`unexpected resolved state: ${JSON.stringify(resolved)}`);
    }
    console.log(`      plan: ${resolved.plan}, active: ${resolved.active}`);
  });

  // Lifecycle flows: the signed-in user drives subscribe, cancel, refund,
  // data-request and delete through the browser, on real backend routes and
  // real webhook triggers, mirroring the corpus's test-provider journey.
  flow('subscribe via test-provider intent activates premium', async (t) => {
    const { page } = state;
    const intent = await callPage(page, () => window.__omega.api('POST', 'payments/intent', {
      provider: 'test',
      productId: 'premium',
      frequency: 'monthly',
    }));
    if (!intent.ok) {
      throw new Error(`intent failed (${intent.status}): ${intent.text}`);
    }
    const reached = await waitForAuthState(
      t,
      page,
      (s) => s.status === 'active' && s.provider === 'test' && s.productId === 'premium',
      'active test-provider subscription',
    );
    console.log(`      plan: ${reached.plan}, active: ${reached.active}`);
  });

  flow('cancel (confirmed) → webhook flips cancellation.pending', async (t) => {
    const { page } = state;
    const cancel = await callPage(page, () => window.__omega.api('POST', 'payments/cancel', {
      confirmed: true,
      skipGuards: true, // sub is seconds old; the 24h guard is for humans
      reason: 'e2e-cancel',
    }));
    if (!cancel.ok || !cancel.json || cancel.json.success !== true) {
      throw new Error(`cancel failed (${cancel.status}): ${cancel.text}`);
    }
    const reached = await waitForAuthState(
      t,
      page,
      (s) => s.cancellationPending === true && s.status === 'active',
      'cancellation pending (status stays active until period end)',
    );
    if (reached.cancelling !== true) {
      throw new Error(`user.cancelling should be true: ${JSON.stringify(reached)}`);
    }
  });

  flow('refund (confirmed) → webhook cancels the subscription', async (t) => {
    const { page } = state;
    const refund = await callPage(page, () => window.__omega.api('POST', 'payments/refund', {
      confirmed: true,
      reason: 'e2e-refund',
      feedback: 'cross-stack lifecycle test',
    }));
    if (!refund.ok || !refund.json || refund.json.success !== true) {
      throw new Error(`refund failed (${refund.status}): ${refund.text}`);
    }
    if (!refund.json.refund || refund.json.refund.full !== true) {
      throw new Error(`refund response missing full refund: ${refund.text}`);
    }
    const reached = await waitForAuthState(
      t,
      page,
      (s) => s.status === 'cancelled',
      'subscription cancelled after refund webhook',
    );
    if (reached.active !== false) {
      throw new Error(`user.active should be false: ${JSON.stringify(reached)}`);
    }
    console.log(`      refund: ${refund.json.refund.unitAmount} (full)`);
  });

  flow('data-request created (pending)', async () => {
    const created = await callPage(state.page, () => window.__omega.api('POST', 'user/data-request', {
      confirmed: true,
      reason: 'e2e-data-request',
    }));
    if (!created.ok || !created.json || !created.json.request || created.json.request.status !== 'pending') {
      throw new Error(`data-request create failed (${created.status}): ${created.text}`);
    }
    state.dataRequestId = created.json.request.id;
    console.log(`      id: ${state.dataRequestId}`);
  });

  flow('data-request status reports the pending request', async () => {
    const status = await callPage(state.page, () => window.__omega.api('GET', 'user/data-request'));
    if (!status.ok || !status.json || !status.json.request) {
      throw new Error(`data-request status failed (${status.status}): ${status.text}`);
    }
    if (status.json.request.id !== state.dataRequestId || status.json.request.status !== 'pending') {
      throw new Error(`unexpected data-request status: ${JSON.stringify(status.json.request)}`);
    }
  });

  flow('data-request cancel removes the pending request', async () => {
    const { page, dataRequestId } = state;
    const cancelled = await callPage(page, () => window.__omega.api('DELETE', 'user/data-request'));
    if (!cancelled.ok || !cancelled.json || !cancelled.json.request || cancelled.json.request.id !== dataRequestId) {
      throw new Error(`data-request cancel failed (${cancelled.status}): ${cancelled.text}`);
    }
    const gone = await callPage(page, () => window.__omega.api('GET', 'user/data-request'));
    if (!gone.ok || !gone.json || gone.json.request !== null) {
      throw new Error(`request should be gone after cancel: ${gone.text}`);
    }
  });

  flow('delete account (allowed post-refund) → it waits, the person signs in and keeps it', async () => {
    const { page } = state;
    const asked = await callPage(page, () => window.__omega.api('DELETE', 'user'));
    if (!asked.ok || !asked.json || asked.json.waiting !== true) {
      throw new Error(`delete did not wait (${asked.status}): ${asked.text}`);
    }
    await callPage(page, () => window.__omega.signOut());
    const uid = await callPage(page, (email, password) => window.__omega.signIn(email, password), EMAIL, PASSWORD);
    if (uid !== state.uid) {
      throw new Error(`signin uid mismatch: ${uid} !== ${state.uid}`);
    }
    const kept = await callPage(page, () => window.__omega.api('DELETE', 'user/deletion'));
    if (!kept.ok || !kept.json || kept.json.success !== true) {
      throw new Error(`keeping the account failed (${kept.status}): ${kept.text}`);
    }
  });

  flow('an admin deletes the account → signin fails', async () => {
    const { page, uid } = state;
    await callPage(page, () => window.__omega.signOut());
    await callPage(page, (email, password) => window.__omega.signIn(email, password), ADMIN_EMAIL, PERSONA_PASSWORD);
    const deleted = await callPage(page, (target) => window.__omega.api('DELETE', 'user', { uid: target }), uid);
    if (!deleted.ok || !deleted.json || deleted.json.success !== true) {
      throw new Error(`delete failed (${deleted.status}): ${deleted.text}`);
    }
    await callPage(page, () => window.__omega.signOut());
    const signinError = await callPage(
      page,
      (email, password) => window.__omega.signIn(email, password)
        .then(() => null)
        .catch((error) => error.message || 'rejected'),
      EMAIL, PASSWORD,
    );
    if (!signinError) {
      throw new Error('signin succeeded for a deleted account');
    }
    console.log(`      signin rejected: ${signinError.slice(0, 60)}`);
  });

  // Last, since a post that is saved or gone reloads every page open on the website
  flow('an admin\'s post is on the website with its picture, and off the list once it is deleted', async (t) => {
    const { harness, page } = state;
    const id = Date.now();
    const title = `Cross stack post ${id}`;
    const address = `/blog/cross-stack-post-${id}`;

    // The backend downloads the picture, and a test run reaches no host but this computer
    const pictures = http.createServer((request, response) => response.writeHead(200, { 'content-type': 'image/png' }).end(PICTURE));
    t.after(() => {
      pictures.closeAllConnections();
      pictures.close();
    });
    await once(pictures.listen(0, '127.0.0.1'), 'listening');

    // The admin signs in on the website, and Node makes the calls: the page may be reloading
    await callPage(page, (email, password) => window.__omega.signIn(email, password), ADMIN_EMAIL, PERSONA_PASSWORD);
    const token = await callPage(page, () => window.__omega.getIdToken());
    const ask = async (method, { query = '', body } = {}) => {
      const response = await fetch(`http://127.0.0.1:${harness.emulatorPorts.hosting}/omega/admin/posts${query}`, {
        method,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: body && JSON.stringify(body),
      });
      const text = await response.text();
      assert.strictEqual(response.status, 200, `${method}: ${text}`);
      return JSON.parse(text);
    };
    const listed = async () => (await ask('GET', { query: '?limit=100' })).posts.map((post) => post.path);

    const made = await ask('POST', {
      body: { title, url: address, description: 'Made by the cross-stack suite', headerImageURL: `http://127.0.0.1:${pictures.address().port}/photo.png`, body: 'The words of the post.', author: 'ada', id },
    });
    // Whatever goes wrong from here on, neither file stays in this brand
    const kept = path.join(harness.targets.web, '.omega', 'local-content');
    t.after(() => [path.relative('targets/web', made.path), `src/assets/images/blog/post-${id}`]
      .forEach((file) => fs.rmSync(path.join(kept, file), { recursive: true, force: true })));
    assert.strictEqual(made.local, true);
    assert.ok((await listed()).includes(made.path));

    await t.waitFor(async () => {
      const response = await page.goto(`${harness.siteUrl}${address}`, { waitUntil: 'load' });
      assert.strictEqual(response.status(), 200);
      assert.ok((await response.text()).includes(title));
    }, { timeout: REBUILD_TIMEOUT, interval: 1000 });
    await page.waitForFunction(
      (folder) => [...document.images].some((image) => image.currentSrc.includes(folder) && image.naturalWidth > 0),
      { timeout: REBUILD_TIMEOUT },
      `/assets/images/blog/post-${id}/`,
    );

    assert.strictEqual((await ask('DELETE', { body: { path: made.path } })).deleted, true);
    assert.ok(!(await listed()).includes(made.path));
    console.log(`      ${made.path}`);
  });
});
