/**
 * The account page's ORDERS list and the refund it makes reachable: the list
 * renders the purchases `payments-orders` holds, and the refund section reaches
 * the backend's one-time refund lane with the order's `orderId`.
 *
 * Both REAL sections run over their own real markup in a page, the refund form
 * filled and sent like a person would. The one seam is the backend: its routes
 * answer whatever the case needs. The last case signs two people in for real, and
 * has the list of sessions beside the orders, since one rule asks for both.
 */
const assert = require('node:assert/strict');
const { describe, test, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const fs = require('node:fs');
const path = require('node:path');
const { stamp } = require('@omega.js/client/modules/stamp.js');
const { User, savedAccount } = require('../../../dist/vendor/account/index.js');
const { settledDoc } = require('../../../dist/vendor/devkit/test/settled-doc.js');
const { accountPage, sectionModule } = require('../../lib/account-page.js');
const { accountSection, ACCOUNT_LAYOUT } = require('../../lib/account-markup.js');
const { googleAuth, claimsOf, CLOUD } = require('../../lib/google-auth.js');

const wait = { timeout: SPAWN_TIMEOUT };

const DAY = 24 * 60 * 60;
const ORDERS = 'GET /omega/user/orders';
const REFUND = 'POST /omega/payments/refund';

// The reason the refund form's radios are answered with
const REFUND_REASON = 'Too expensive';

/** An order summary as GET /user/orders hands it back (routes/user/orders/get.js) */
function orderSummary(id, { type = 'one-time', name = '100 Credits', ago = DAY, status = 'completed', refundable = true, unitAmount = 999, currency = 'USD' } = {}) {
  return {
    id: id,
    type: type,
    productId: 'credits-100',
    productName: name,
    status: status,
    refunded: status === 'refunded',
    refundable: refundable,
    unitAmount: unitAmount,
    currency: currency,
    frequency: type === 'one-time' ? 'once' : 'monthly',
    provider: 'stripe',
    date: stamp(stamp().timestampUNIX - ago),
  };
}

const FREE_ACCOUNT = { subscription: { product: { id: 'basic', name: 'Basic' }, status: 'active' } };

/** Stand both sections up over their markup, `orders` the history the backend answers with and `refund` what it says of one it made. */
async function ordersPage(orders = [], refund = undefined) {
  return accountPage({
    html: `${await accountSection('orders')}${await accountSection('refund')}`,
    // Both in the one bundle, as the page imports them, so they share the ONE orders module, which is the point.
    modules: { orders: sectionModule('orders'), refund: sectionModule('refund') },
    routes: { [ORDERS]: { json: { orders } }, [REFUND]: { json: { success: true, refund } } },
  });
}

/** The orders list, once its section has loaded: each row's words, the orders it offers a refund on, and the badge. */
async function ordersList(orders) {
  const { call } = await ordersPage(orders);

  return call(async ({ account, orders: section }, stored) => {
    await section.loadData(account.signedIn(stored), null);

    const $list = document.getElementById('orders-list');
    return {
      text: $list.textContent,
      offered: [...$list.querySelectorAll('button[data-order-id]')].map(($button) => $button.dataset.orderId),
      badge: document.getElementById('orders-badge').textContent,
    };
  }, FREE_ACCOUNT);
}

/** Which of the refund section's two blocks is shown, for a history of `orders`. */
async function refundEligibility(orders) {
  const { call } = await ordersPage(orders);

  return call(async ({ account, refund }, stored) => {
    await refund.loadData(account.signedIn(stored), null);

    const shown = (id) => !document.getElementById(id).classList.contains('d-none');
    return { eligible: shown('refund-eligible'), ineligible: shown('refund-ineligible') };
  }, FREE_ACCOUNT);
}

/** Fill the refund form as a person would and send it; hand back what was posted. */
async function sendRefund(t, { call, requests }, feedback) {
  await call((modules, reason, words) => {
    const $form = document.getElementById('refund-form');

    $form.querySelector(`input[name="refund_reason"][value="${reason}"]`).click();
    $form.querySelector('[name="feedback"]').value = words;
    document.getElementById('refund-confirm-checkbox').click();
    document.getElementById('refund-submit-btn').click();
  }, REFUND_REASON, feedback);

  await t.waitFor(() => assert.strictEqual(requests(REFUND).length, 1, 'the form posts to the refund route'), { timeout: SPAWN_TIMEOUT });
  return requests(REFUND)[0].body;
}

describe('account-orders', () => {
  test('the account layout carries the orders section and the refund subject picker', () => {
    // The premise both modules are built on: a section that is not in the markup
    // renders into nothing, and no assertion over the modules alone would see it.
    const layout = fs.readFileSync(ACCOUNT_LAYOUT, 'utf8');

    assert.match(layout, /id="orders-section"/, 'the orders section exists');
    assert.match(layout, /id="orders-list"/, 'with the container the rows render into');
    assert.match(layout, /id="refund-subject"/, 'and the refund form carries its subject picker');

    const picker = layout.match(/<div[^>]*id="refund-subject-picker"[^>]*>/);

    assert.ok(picker, 'the picker wrapper is there');
    assert.match(picker[0], /class="[^"]*\bd-none\b/, 'and it ships hidden: a subscription-only account never sees it');

    // The nav rail is built from the frontmatter list, so a section with no entry
    // is a section nobody can click to.
    assert.match(layout, /- id: "orders"/, 'the section is in the page\'s own nav list');
  });

  test('the orders list renders the purchases the route hands back', async () => {
    const list = await ordersList([
      orderSummary('1111-2222-3333', { name: '100 Credits', unitAmount: 999 }),
      orderSummary('4444-5555-6666', { name: 'Launch Kit', unitAmount: 4999, ago: 40 * DAY, status: 'refunded', refundable: false }),
    ]);

    assert.ok(list.text.includes('100 Credits'), 'the purchase is named');
    assert.ok(list.text.includes('1111-2222-3333'), 'with its order number');
    assert.ok(list.text.includes('$9.99'), 'and what was paid');
    assert.ok(list.text.includes('Launch Kit'), 'every purchase is listed, not just the refundable ones');
    assert.ok(list.text.includes('Refunded'), 'and a refunded purchase says so');
    assert.strictEqual(list.badge, '2', 'the badge counts them');
    assert.ok(!/NaN|undefined|Invalid Date/.test(list.text), `every row reads as a real purchase: ${list.text}`);
  });

  test('each purchase shows its price in the currency it was paid in', async () => {
    const { text } = await ordersList([
      orderSummary('1111-2222-3333', { unitAmount: 999, currency: 'EUR' }),
      orderSummary('4444-5555-6666', { unitAmount: 4999, currency: 'USD' }),
    ]);

    assert.ok(text.includes('€9.99') && text.includes('$49.99'), text);
  });

  test('an account with no purchases is told so, not left on the loading copy', async () => {
    const list = await ordersList([]);

    assert.match(list.text, /not made any purchases/i, 'the empty state replaces the loading line');
    assert.strictEqual(list.badge, '0', 'and the badge agrees');
  });

  test('only an order the BACKEND calls refundable is offered the button', async () => {
    const list = await ordersList([
      orderSummary('1111-1111-1111', { refundable: true }),
      orderSummary('2222-2222-2222', { refundable: false, status: 'refunded' }),
    ]);

    assert.deepStrictEqual(list.offered, ['1111-1111-1111'], 'the refunded purchase is never offered a second refund');
  });

  test('a purchase that never completed reads as unpaid, not as Unknown', async () => {
    // The status is the provider's own word passed straight through
    // (libraries/payment/providers/stripe.js:485), so a checkout that was opened
    // and abandoned lands as `open`: a pill with no entry read "Unknown", which
    // tells the customer nothing about a payment that simply did not happen.
    const { text } = await ordersList([orderSummary('7070-7070-7070', { status: 'open', refundable: false })]);

    assert.ok(text.includes('Unpaid'), `an incomplete purchase says so: ${text}`);
    assert.ok(!text.includes('Unknown'), 'and never falls through to the unknown pill');
  });

  test('a one-time purchase alone makes the refund section eligible', async () => {
    // A Basic account with a refundable purchase is eligible: eligibility must
    // not read only the subscription, which a one-time purchase never touches.
    assert.deepStrictEqual(await refundEligibility([orderSummary('3333-3333-3333')]), { eligible: true, ineligible: false }, 'the form is offered, and the "not eligible" notice is gone');
  });

  test('with nothing refundable at all, the section still says no', async () => {
    assert.deepStrictEqual(await refundEligibility([orderSummary('4444-4444-4444', { refundable: false })]), { eligible: false, ineligible: true }, 'no form for an account with nothing to refund, and the notice explains why');
  });

  test('the subject picker names each refundable purchase, and the pick from the orders list is honoured', async () => {
    const { call } = await ordersPage([
      orderSummary('5555-5555-5555', { name: '100 Credits' }),
      orderSummary('6666-6666-6666', { name: 'Launch Kit', unitAmount: 4999 }),
    ]);

    const picker = await call(async ({ account, orders, refund }, stored) => {
      // init() is what the page calls before any data lands: it wires the
      // list's delegated click, which is the handoff under test.
      orders.init();

      await orders.loadData(account.signedIn(stored), null);
      await refund.loadData(account.signedIn(stored), null);

      // The click hands the pick to the shared module and sends the page to the
      // refund section, which reads it when shown.
      document.querySelector('#orders-list [data-order-id="6666-6666-6666"]').click();
      refund.onShow();

      const $subject = document.getElementById('refund-subject');
      return {
        hash: location.hash,
        options: [...$subject.options].map(($option) => ({ value: $option.value, label: $option.textContent })),
        shown: !document.getElementById('refund-subject-picker').classList.contains('d-none'),
        value: $subject.value,
      };
    }, FREE_ACCOUNT);

    assert.strictEqual(picker.hash, '#refund', 'the click sends the page to the refund section');
    assert.deepStrictEqual(picker.options.map(({ value }) => value), ['5555-5555-5555', '6666-6666-6666'], 'each refundable purchase is a subject, both of them');
    assert.ok(picker.options[0].label.includes('100 Credits') && picker.options[1].label.includes('Launch Kit'), 'named by what was bought');
    assert.strictEqual(picker.shown, true, 'the picker shows when there is a choice');
    assert.strictEqual(picker.value, '6666-6666-6666', 'the order the customer pressed the button on is the one selected');
  });

  test('a refund on a picked purchase posts that order id', async (t) => {
    // One endpoint, two subjects: the orderId is the ONLY thing that tells the
    // route which one it is being asked for (payments/refund/post.js), and it is
    // read off the picker at submit time, so nothing but sending the form sees it.
    const page = await ordersPage([orderSummary('8888-8888-8888')]);

    await page.call(async ({ account, orders, refund }, stored) => {
      orders.init();
      refund.init();

      await orders.loadData(account.signedIn(stored), null);
      await refund.loadData(account.signedIn(stored), null);

      document.querySelector('#orders-list [data-order-id="8888-8888-8888"]').click();
      refund.onShow();
    }, FREE_ACCOUNT);

    assert.deepStrictEqual(await sendRefund(t, page, 'Bought the wrong one'), {
      confirmed: true,
      reason: REFUND_REASON,
      feedback: 'Bought the wrong one',
      orderId: '8888-8888-8888',
    }, 'the body names the purchase, the reason and the confirmation, and nothing else');
  });

  test('a subscription refund posts no order id at all', async (t) => {
    // An ABSENT orderId is what the route reads as "the subscription": an empty
    // string would be a named order it could not find, so the key must not ride
    const page = await ordersPage([]);

    await page.call(async ({ account, refund }, stored) => {
      refund.init();
      await refund.loadData(account.signedIn(stored), null);
    }, { subscription: { product: { id: 'pro', name: 'Pro' }, status: 'cancelled' } });

    assert.deepStrictEqual(await sendRefund(t, page, 'No longer needed'), {
      confirmed: true,
      reason: REFUND_REASON,
      feedback: 'No longer needed',
    }, 'the subscription subject is the ABSENCE of an orderId, never an empty one');
  });

  test('a refund is told in the currency the backend names, in small letters too', async (t) => {
    const page = await ordersPage([], { unitAmount: 1000, currency: 'eur', full: true });
    await page.call(async ({ account, refund }, stored) => {
      refund.init();
      await refund.loadData(account.signedIn(stored), null);
    }, { subscription: { product: { id: 'pro', name: 'Pro' }, status: 'cancelled' } });

    await sendRefund(t, page, 'No longer needed');

    await t.waitFor(async () => assert.match(await page.call(() => document.body.textContent), /Your full refund of €10\.00 has been processed/), wait);
  });

  test('one fetch serves both sections', async () => {
    const { call, requests } = await ordersPage([orderSummary('7777-7777-7777')]);

    await call(async ({ account, orders, refund }, stored) => {
      await orders.loadData(account.signedIn(stored), null);
      await refund.loadData(account.signedIn(stored), null);
    }, FREE_ACCOUNT);

    assert.strictEqual(requests(ORDERS).length, 1, 'the history is asked for once, through the read route');
  });

  test('a person whose saved account is drawn over another\'s finds their purchases and sessions once their record has landed, and neither list says meanwhile that it has none or could not be loaded', async (t) => {
    const HELD = {
      'ada@brand.test': { order: '1111-2222-3333', ip: '203.0.113.7' },
      'bob@brand.test': { order: '4444-5555-6666', ip: '198.51.100.9' },
    };
    const [ADA, BOB] = Object.keys(HELD);
    const heldBy = ({ headers }) => HELD[claimsOf(headers.authorization).email];
    const { call } = await accountPage({
      html: `${await accountSection('orders')}${await accountSection('security')}`,
      modules: {
        orders: sectionModule('orders'),
        security: sectionModule('security'),
        recorders: path.join(__dirname, '..', '..', 'lib', 'page', 'recorders.js'),
      },
      routes: {
        ...googleAuth(),
        [ORDERS]: (request) => ({ json: { orders: [orderSummary(heldBy(request).order)] } }),
        'GET /omega/user/sessions': (request) => ({ json: { login: { platform: 'mac', ip: heldBy(request).ip, timestampUNIX: 1767312000 } } }),
      },
      config: { environment: 'production', brand: { id: 'test', url: 'https://brand.test' }, cloud: CLOUD },
    });
    await call(({ omega, orders, security, recorders }, late) => {
      const { promise: arrived, resolve: arrive } = Promise.withResolvers();
      window.arrive = arrive;
      recorders.answerAccount(async (uid) => { if (uid === late) await arrived; return {}; });

      // Each time a list is drawn, all it says then
      const wordsOf = (nodes) => [...nodes].map(({ textContent }) => textContent).join(' ').trim();
      const $lists = ['orders-list', 'active-sessions-list'].map((id) => document.getElementById(id));
      window.shown = () => $lists.map(({ childNodes }) => wordsOf(childNodes));
      window.loading = window.shown();
      window.said = [];
      const drawn = new MutationObserver((changes) => window.said.push(...changes.map(({ addedNodes }) => wordsOf(addedNodes))));
      $lists.forEach(($list) => drawn.observe($list, { childList: true }));

      omega.auth.listen(({ user }, last) => [orders, security].forEach((section) => section.loadData(user, last)));
    }, BOB);
    const signIn = (email) => call(async ({ omega }, given) => { await omega.auth.signInWithEmailAndPassword(given, 'a-password'); }, email);
    const lists = (email) => t.waitFor(async () => {
      const [orders, sessions] = await call(() => window.shown());
      assert.ok(orders.includes(HELD[email].order) && sessions.includes(HELD[email].ip), JSON.stringify([orders, sessions]));
    }, wait);
    await signIn(ADA);
    await lists(ADA);
    // Another tab of this browser had him signed in
    await call(({ omega }, saved) => { omega.storage.set('auth', saved); }, savedAccount(new User(settledDoc(), { uid: BOB, email: BOB })));

    await signIn(BOB);
    await t.waitFor(async () => assert.deepStrictEqual(await call(({ omega }) => {
      const { user, saved } = omega.bindings.getContext().auth;
      return { drawn: user.uid, saved, page: omega.auth.user.uid };
    }), { drawn: BOB, saved: true, page: ADA }, 'the premise'), wait);
    await call(() => { window.arrive(); });
    await lists(BOB);

    // A list says that it loads, as the page's markup does, or holds what one of the two has. A session that
    // could not be loaded is told by its absence: the current one stands there alone
    const { said, loading } = await call(() => ({ said: window.said, loading: window.loading }));
    const held = Object.values(HELD).flatMap(Object.values);
    assert.deepStrictEqual(said.filter((words) => !loading.includes(words) && !held.some((one) => words.includes(one))), []);
  });
});
