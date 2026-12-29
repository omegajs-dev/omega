/**
 * The admin dashboard (`core/js/pages/admin/index.js`). Its subscriber stat: every
 * active subscriber is counted, and revenue is what each one's own product prices
 * their cadence at. Its tools: what "Run daily" and "Run backup" ask the backend for.
 *
 * The REAL page module runs over the real client, on Firestore and Auth emulators
 * under the framework's real Firestore rules: an admin signs in, and the subscribers
 * are users documents the case seeds.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { startFirebase } = require('../../../dist/vendor/devkit/test/firebase-emulator.js');
const { describe, test, before, after, needs, casePage, PAGE_CONFIG, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const { clientConfig } = require('../../../dist/vendor/config/index.js');
const { adminMarkup } = require('../../lib/admin-markup.js');
const { adminPage } = require('../../lib/admin-page.js');
const { RULES_SKIP, frameworkRules } = require('../../lib/framework-rules.js');
const { settledDoc } = require('../../../dist/vendor/devkit/test/settled-doc.js');
const { CORE_DIR } = require('../../lib/web-target.js');


const DASHBOARD = path.join(CORE_DIR, 'js', 'pages', 'admin', 'index.js');

// The two figures the stat card shows
const MARKUP = '<span id="stat-mrr"></span><span id="stat-mrr-count"></span>';

describe('admin-dashboard', { skip: RULES_SKIP || needs('firebase', 'java') }, () => {
  let projects = 0;

  /**
   * The dashboard for an admin of the case's own, over a brand selling `products` in `currency`,
   * its subscribers seeded as `<product>:<cadence>` to how many are active on it.
   * @returns {Promise<{mrr: string, count: string}>} the stat card once it is filled
   */
  async function dashboard(t, products, subscribers, currency = 'USD') {
    projects += 1;
    // The stat counts the whole users collection, so each case holds a project of its own
    const firebase = await startFirebase({ projectId: `demo-omega-web-admin-dashboard-${projects}`, prefix: 'omega-web-admin-dashboard-', rules: frameworkRules() });
    t.after(() => firebase.stop());
    const admin = await firebase.account({ doc: settledDoc({ roles: { admin: true } }) });
    let seeded = 0;

    for (const [plan, count] of Object.entries(subscribers)) {
      const [product, frequency] = plan.split(':');

      for (let i = 0; i < count; i += 1) {
        seeded += 1;
        await firebase.seed(`users/subscriber-${seeded}`, { subscription: { status: 'active', product: { id: product }, payment: { frequency } } });
      }
    }

    const { load, call } = await casePage({
      url: 'https://brand.test/admin',
      html: MARKUP,
      routes: { ...firebase.routes, 'GET /feeds/posts.json': { json: { items: [] } } },
    });

    await load({ dashboard: DASHBOARD });
    await call(async ({ omega, dashboard: page }, config, signIn) => {
      await omega.initialize(config);
      await omega.auth.signInWithEmailAndPassword(signIn.email, signIn.password);
      // The page reads the state already landed, as a load that restored the admin's
      // session does, so it starts once the signed-in state has
      await new Promise((resolve) => omega.auth.listen((state) => state.user.authenticated && resolve()));
      await page.default();
    }, {
      ...PAGE_CONFIG,
      ...clientConfig({ payment: { currency, providers: { stripe: { publishableKey: 'pk_test_123' } }, products } }),
      ...firebase.config,
    }, { email: admin.email, password: admin.password });

    return t.waitFor(async () => {
      const card = await call(() => ({ mrr: document.getElementById('stat-mrr').textContent, count: document.getElementById('stat-mrr-count').textContent }));
      assert.notStrictEqual(card.count, '', 'the stat card is filled');
      return card;
    }, { timeout: SPAWN_TIMEOUT });
  }

  test('a subscriber on a cadence their product no longer prices is counted, with no revenue', async (t) => {
    // Premium sells monthly only now; one subscriber still bills annually on it,
    // a cadence Pro prices.
    const products = [
      { id: 'premium', name: 'Premium', type: 'subscription', unitAmount: { monthly: 1000 } },
      { id: 'pro', name: 'Pro', type: 'subscription', unitAmount: { annually: 12000 } },
    ];

    const card = await dashboard(t, products, { 'premium:monthly': 2, 'premium:annually': 1, 'pro:annually': 1 });

    assert.strictEqual(card.count, '4 subscribers', 'the grandfathered subscriber is counted');
    assert.strictEqual(card.mrr, '$30', 'and adds nothing: 2 x $10 monthly plus $120 a year over 12 months');
  });

  test('a subscriber on a cadence no product prices is counted, with no revenue', async (t) => {
    // Neither product sells weekly; one subscriber still bills weekly on Premium.
    const products = [
      { id: 'premium', name: 'Premium', type: 'subscription', unitAmount: { monthly: 1000 } },
      { id: 'pro', name: 'Pro', type: 'subscription', unitAmount: { annually: 12000 } },
    ];

    const card = await dashboard(t, products, { 'premium:monthly': 1, 'premium:weekly': 1 });

    assert.strictEqual(card.count, '2 subscribers', 'the weekly subscriber is counted');
    assert.strictEqual(card.mrr, '$10', 'and adds nothing: only the $10 monthly subscriber pays');
  });

  test('a brand in euros reads its monthly revenue in euros, with no cents', async (t) => {
    const products = [
      { id: 'premium', name: 'Premium', type: 'subscription', unitAmount: { monthly: 1000, annually: 10000 } },
    ];

    const card = await dashboard(t, products, { 'premium:monthly': 1, 'premium:annually': 1 }, 'EUR');

    assert.strictEqual(card.mrr, '€18', '10 a month plus 100 a year over 12 months, 18.33');
  });
});

describe('admin-dashboard-tools', { skip: RULES_SKIP || needs('firebase', 'java') }, () => {
  let firebase;

  before(async () => {
    firebase = await startFirebase({ projectId: 'demo-omega-web-admin-dashboard-tools', prefix: 'omega-web-admin-dashboard-tools-', rules: frameworkRules() });
  });
  after(() => firebase?.stop());

  /**
   * Press a button of the dashboard as its layout draws it, for an admin who says yes to what it asks.
   * @param {object} t - The case's context.
   * @param {{ button: string, result: string, route: string }} tool - What it presses, where its line shows, and the route it asks.
   * @param {object} answer - The route's.
   * @returns {Promise<{ asked: object[], line: string }>} Each call the backend got, and the line the page shows.
   */
  async function press(t, { button, result, route }, answer) {
    const { call, page, requests } = await adminPage(firebase, '', {
      html: adminMarkup('dashboard/index'),
      routes: { 'GET /feeds/posts.json': { json: { items: [] } }, [route]: answer },
    });
    page.on('dialog', (dialog) => { dialog.accept(); });

    await call((loaded, selector) => { document.querySelector(selector).click(); }, button);

    const line = await t.waitFor(async () => {
      const shown = await call((loaded, selector) => {
        const $result = document.querySelector(selector);
        return $result.classList.contains('d-none') ? '' : $result.textContent;
      }, result);
      assert.notStrictEqual(shown, '', 'the page says how it went');
      return shown;
    }, { timeout: SPAWN_TIMEOUT });

    const asked = requests().filter(({ path: to }) => to.startsWith('/omega/')).map(({ method, path: to, body }) => ({ route: `${method} ${to}`, body }));

    return { asked, line };
  }

  for (const { named, body, done, failed, ...tool } of [
    {
      named: '"Run daily"', button: '[data-cron-id="daily"]', result: '#cron-result', route: 'POST /omega/admin/cron/run', body: { id: 'daily' },
      done: 'Cron daily completed successfully', failed: 'Cron daily failed: it broke',
    },
    {
      named: '"Run backup"', button: '#btn-run-backup', result: '#backup-result', route: 'POST /omega/admin/backups', body: {},
      done: 'Backup started successfully', failed: 'Backup failed: it broke',
    },
  ]) {
    test(`${named} asks the backend for it once, and the page says that it went through`, async (t) => {
      assert.deepStrictEqual(await press(t, tool, { json: { success: true } }), { asked: [{ route: tool.route, body }], line: done });
    });

    test(`${named} that fails says so, with the backend's words`, async (t) => {
      assert.strictEqual((await press(t, tool, { status: 500, body: 'it broke' })).line, failed);
    });
  }
});

describe('admin-dashboard-signup-days', () => {
  test('the signup chart buckets UTC days, wherever the admin is', async () => {
    // Already Dec 18 in Kiritimati, still Dec 17 in UTC
    const { load, call } = await casePage({ url: 'https://brand.test/admin', timeZone: 'Pacific/Kiritimati' });
    await load({ dashboard: DASHBOARD });
    const buckets = await call(({ dashboard }, now) => dashboard.dayBuckets(new Date(now), 14), Date.parse('2026-12-17T12:00:00Z'));
    const unix = (iso) => Date.parse(iso) / 1000;

    assert.strictEqual(buckets.length, 14);
    assert.strictEqual(buckets[0].startUNIX, unix('2026-12-04T00:00:00Z'), 'the first day starts at UTC midnight');
    assert.deepStrictEqual([buckets[13].startUNIX, buckets[13].endUNIX], [unix('2026-12-17T00:00:00Z'), unix('2026-12-18T00:00:00Z')], 'today is the UTC day');
    assert.match(buckets[13].label, /\b17\b/, 'and is labelled with its UTC date');
  });
});
