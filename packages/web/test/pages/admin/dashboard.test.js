/**
 * The admin dashboard's subscriber stat (`core/js/pages/admin/index.js`): every
 * active subscriber is counted, and revenue is what each one's own product prices
 * their cadence at.
 *
 * The REAL page module runs over the real client, on Firestore and Auth emulators of
 * the case's own under the framework's real Firestore rules: an admin signs in, and
 * the subscribers are users documents the case seeds.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { startFirebase } = require('../../../dist/vendor/devkit/test/firebase-emulator.js');
const { describe, test, needs, casePage, PAGE_CONFIG, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const { clientConfig } = require('../../../dist/vendor/config/index.js');
const { RULES_SKIP, frameworkRules } = require('../../lib/framework-rules.js');
const { CORE_DIR } = require('../../lib/web-target.js');


const DASHBOARD = path.join(CORE_DIR, 'js', 'pages', 'admin', 'index.js');

// The two figures the stat card shows
const MARKUP = '<span id="stat-mrr"></span><span id="stat-mrr-count"></span>';

describe('admin-dashboard', { skip: RULES_SKIP || needs('firebase', 'java') }, () => {
  let projects = 0;

  /**
   * The dashboard for an admin of the case's own, over a brand selling `products`, its
   * subscribers seeded as `<product>:<cadence>` to how many are active on it.
   * @returns {Promise<{mrr: string, count: string}>} the stat card once it is filled
   */
  async function dashboard(t, products, subscribers) {
    projects += 1;
    // The stat counts the whole users collection, so each case holds a project of its own
    const firebase = await startFirebase({ projectId: `demo-omega-web-admin-dashboard-${projects}`, prefix: 'omega-web-admin-dashboard-', rules: frameworkRules() });
    t.after(() => firebase.stop());
    const admin = await firebase.account({ doc: { roles: { admin: true } } });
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
      ...clientConfig({ payment: { providers: { stripe: { publishableKey: 'pk_test_123' } }, products } }),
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
      { id: 'premium', name: 'Premium', type: 'subscription', prices: { monthly: 10 } },
      { id: 'pro', name: 'Pro', type: 'subscription', prices: { annually: 120 } },
    ];

    const card = await dashboard(t, products, { 'premium:monthly': 2, 'premium:annually': 1, 'pro:annually': 1 });

    assert.strictEqual(card.count, '4 subscribers', 'the grandfathered subscriber is counted');
    assert.strictEqual(card.mrr, '$30', 'and adds nothing: 2 x $10 monthly plus $120 a year over 12 months');
  });

  test('a subscriber on a cadence no product prices is counted, with no revenue', async (t) => {
    // Neither product sells weekly; one subscriber still bills weekly on Premium.
    const products = [
      { id: 'premium', name: 'Premium', type: 'subscription', prices: { monthly: 10 } },
      { id: 'pro', name: 'Pro', type: 'subscription', prices: { annually: 120 } },
    ];

    const card = await dashboard(t, products, { 'premium:monthly': 1, 'premium:weekly': 1 });

    assert.strictEqual(card.count, '2 subscribers', 'the weekly subscriber is counted');
    assert.strictEqual(card.mrr, '$10', 'and adds nothing: only the $10 monthly subscriber pays');
  });
});
