/**
 * OMEGA Playground's own browser suite, run by the brand-root `omega test` walk
 * before every target.
 *
 * Infrastructure is the shared harness from @omega.js/devkit: the classic-port
 * hold, the backend emulator with its seeded personas, the web target's real dev
 * server, and the browser (resolved from this brand root, which is why nothing
 * here installs puppeteer). This file is only the brand-specific cases.
 * A CI run or OMEGA_SKIP_E2E=1 skips it (e2eSkipReason).
 */
const assert = require('node:assert/strict');
const path = require('path');
const { describe, test, before, after } = require('@omega.js/devkit/test');
const { E2eHarness, e2eSkipReason, CASE_TIMEOUT } = require('@omega.js/devkit/test/e2e-harness');

const BRAND_ROOT = path.join(__dirname, '..', '..');
const REDIRECT_TIMEOUT = 30000;

describe('OMEGA Playground e2e', { skip: e2eSkipReason(process.env) }, () => {
  let harness = null;
  let page = null;

  before(async () => {
    harness = new E2eHarness(BRAND_ROOT);
    await harness.boot();

    const browser = await harness.launchBrowser();
    page = await browser.newPage();
    await harness.preparePage(page);
  });

  after(async () => {
    // A `before` that threw before the harness existed leaves nothing to stop.
    if (harness) await harness.teardown();
  });

  test('a signed-out visit to /notes lands on /signup, carrying /notes back', { timeout: CASE_TIMEOUT }, async (t) => {
    // The build suite reads the policy off the page; only a browser runs it:
    // the client boots, asks the auth emulator, finds nobody, and redirects.
    await page.goto(`${harness.siteUrl}/notes`, { waitUntil: 'load' });

    await t.waitFor(
      () => assert.strictEqual(new URL(page.url()).pathname, '/signup', 'the auth policy redirected to /signup (see page.log)'),
      { timeout: REDIRECT_TIMEOUT, interval: 250 },
    );

    const landed = new URL(page.url());
    const back = landed.searchParams.get('returnUrl');
    assert.ok(back, 'the redirect carries a returnUrl');
    assert.strictEqual(new URL(back).pathname, '/notes', 'the returnUrl is the /notes page the visitor asked for');
    // Auth connects at boot; Firestore connects inside its loader, on first use
    assert.ok(
      harness.pageConsole.some((line) => line.includes('[@omega.js/client:firebase] Connecting the auth emulator')),
      'the verdict came from this stack: the client connected to the emulators',
    );
    console.log(`      ${landed.pathname}?returnUrl=${new URL(back).pathname}`);
  });
});
