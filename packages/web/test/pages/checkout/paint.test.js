/**
 * The checkout page's paint order (`core/js/pages/payment/checkout/index.js`)
 * under the page paint contract (docs/web/page-contract.md).
 *
 * Every price, plan tile and pay button is copy the build config already knows, so
 * none may wait as a skeleton for auth, trial eligibility or reCAPTCHA.
 *
 * The harness (test/lib/checkout-boot.js) drives the REAL page with the
 * trial-eligibility request held OPEN, which is the whole point: everything
 * asserted below happens while the server has not answered.
 */
const assert = require('node:assert/strict');
const { describe, test, happensWithin, SPAWN_TIMEOUT } = require('@omega.js/web/test');

const { User, savedAccount } = require('../../../dist/vendor/account/index.js');
const { settledDoc } = require('../../../dist/vendor/devkit/test/settled-doc.js');
const { bootCheckout, ELIGIBILITY, DISCOUNT } = require('../../lib/checkout-boot.js');
const { googleAuth, AUTH } = require('../../lib/google-auth.js');
const { WAKEUP_ROUTE } = require('@omega.js/client/modules/request.js');

const RECAPTCHA = 'GET https://www.google.com/recaptcha/api.js';

// A plan that sells no trial, whose order is priced with nothing to ask.
const NO_TRIAL = { id: 'premium', name: 'Premium', type: 'subscription', unitAmount: { monthly: 1000, annually: 10000 } };

const orderPaints = ({ paints }) => paints.filter((paint) => paint.order);

/** What the buyer reads, the parts that are hidden left out, and the words of the whole page with them. */
const wordsOf = ({ call }) => call(() => {
  const words = ($one) => $one.textContent.replace(/\s+/g, ' ').trim();
  const shown = (selector) => [...document.querySelectorAll(selector)].filter(($one) => !$one.closest('[hidden]')).map(words);

  return {
    tiles: shown('.omega-checkout__tile-price'),
    line: shown('.omega-checkout__product [data-omega-bind="@text checkout.pricing.frequencyPaymentText"]')[0],
    rows: shown('.omega-receipt__row'),
    terms: shown('.omega-checkout__fineprint')[0],
    code: shown('.omega-checkout__row-ok.small')[0],
    page: words(document.body),
  };
});

describe('checkout-paint', () => {
  test('prices, plans and pay buttons paint before eligibility answers', async (t) => {
    const { look, requests } = await bootCheckout(t);

    const { paints } = await look();
    assert.strictEqual(requests(ELIGIBILITY).length, 1, 'the server was asked');
    assert.strictEqual(paints.length, 1, 'exactly one paint lands while the server is still thinking');

    const [paint] = paints;
    assert.ok(paint.checkout, 'and it is the build-config half');
    assert.strictEqual(paint.checkout.product.name, 'Premium', 'the product is named, not "Loading..."');
    assert.strictEqual(paint.checkout.pricing.monthlyPrice, '$10', 'the plan tiles carry real prices');
    assert.strictEqual(paint.checkout.pricing.annualMonthlyRate, '$8.34');
    assert.strictEqual(paint.checkout.pricing.savingsBadge, 'Save 17%', '$100 a year against twelve months of $10');
    assert.strictEqual(paint.checkout.frequencies.annually, true, 'the frequency radios know what this product sells');
    assert.strictEqual(paint.checkout.paymentMethods.card, true, 'and the pay buttons know which providers are configured');
  });

  for (const [annually, tile, line] of [[12000, '$10/mo', '$120.00 annually'], [7900, '$6.59/mo', '$79.00 annually']]) {
    test(`${annually} a year is ${tile} on its tile, and ${line} on the order`, async (t) => {
      const checkout = await bootCheckout(t, { product: { ...NO_TRIAL, unitAmount: { annually } } });
      const words = await wordsOf(checkout);

      assert.deepStrictEqual([words.tiles, words.line], [[tile], line]);
    });
  }

  // The two brands that sell the same plan, each with a flat code of 10 on it
  for (const [currency, sign] of [['EUR', '€'], ['USD', '$']]) {
    test(`a brand that sells in ${currency} writes ${sign} on every price of the page`, async (t) => {
      const checkout = await bootCheckout(t, {
        product: NO_TRIAL,
        currency,
        routes: { [DISCOUNT]: { json: { valid: true, code: 'TENOFF', unitAmount: 1000, duration: 'once' } } },
      });
      await checkout.until(({ paints }) => assert.ok(paints.some((paint) => paint.order), 'the money line is painted'));
      await checkout.page.type('#discount-code', 'tenoff');
      await checkout.page.click('#apply-discount');
      await checkout.until(({ paints }) => assert.strictEqual(paints.at(-1).checkout.discount.success, true, 'the code is applied'));
      const words = await wordsOf(checkout);

      assert.deepStrictEqual(words.tiles, [`${sign}8.34/mo`, `${sign}10/mo`]);
      assert.strictEqual(words.line, `${sign}100.00 annually`);
      assert.strictEqual(words.code, `Discount applied: ${sign}10.00 off`);
      assert.deepStrictEqual(words.rows, [`Subtotal ${sign}100.00`, `Discount (TENOFF) -${sign}10.00`, `Total due today ${sign}90.00`]);
      assert.ok(words.terms.includes(`for ${sign}100.00 plus applicable tax`), words.terms);
      assert.deepStrictEqual(['€', '$'].filter((one) => words.page.includes(one)), [sign], 'no other sign stands on the page');
    });
  }

  test('a brand in euros takes a free trial off in euros', async (t) => {
    const checkout = await bootCheckout(t, { search: '?product=premium&frequency=monthly', currency: 'EUR' });
    await checkout.answerEligibility(true);

    assert.deepStrictEqual((await wordsOf(checkout)).rows, ['Subtotal €10.00', 'Free trial -€10.00', 'Total due today €0.00']);
  });

  test('the money line and the trial spot are NOT in that first paint', async (t) => {
    const checkout = await bootCheckout(t);

    const [paint] = (await checkout.look()).paints;
    assert.strictEqual(paint.order, undefined, 'the half the server decides has not been published');
    assert.strictEqual(paint.checkout.trial, undefined, 'so no trial answer rides the build-config paint');
    assert.strictEqual(paint.checkout.pricing.total, undefined, 'and neither does a total that eligibility would change');
  });

  test('a frequency change before the answer redraws the prices, never the money line', async (t) => {
    // A user action before the eligibility answer redraws the build-config half
    // alone: publishing every root would write "$10.00 due today" into the total,
    // then "$0.00" plus a trial note when the answer lands.
    const checkout = await bootCheckout(t);

    await checkout.page.click('#monthly');
    const { paints } = await checkout.until((seen) => assert.ok(seen.paints.length >= 2, 'the frequency change redrew the page'));

    assert.ok(paints.every((paint) => paint.order === undefined), 'no paint published the order root while the server had not answered');
    assert.strictEqual(paints.at(-1).checkout.pricing.frequencyPaymentText, '$10.00 monthly', 'and the prices did follow the new cadence');

    const orders = orderPaints(await checkout.answerEligibility(true));
    assert.strictEqual(orders.length, 1, 'the money line is still written exactly once, after the answer');
    assert.strictEqual(orders[0].order.total, '$0.00', 'and it is the trial price, never a value it flipped from');
  });

  test('the trial answer resolves the money line ONCE, with no flip before it', async (t) => {
    const checkout = await bootCheckout(t);

    const orders = orderPaints(await checkout.answerEligibility(true));
    assert.strictEqual(orders.length, 1, 'the trial spot and the money line are written exactly once');
    assert.strictEqual(orders[0].order.trial.show, true, 'the eligible visitor gets the trial note');
    assert.strictEqual(orders[0].order.total, '$0.00', 'and nothing is due today');
  });

  test('a server that never answers is UNKNOWN, not "not eligible"', async (t) => {
    // The deadline answers when the backend does not: the page quotes no
    // trial (never a price the server has not confirmed), and the pay buttons arm
    // anyway. What the intent route is then ASKED for is the payload's own rule
    // (trial-payload.test.js): an unknown answer still asks for the trial.
    const checkout = await bootCheckout(t);
    const { clock, page } = checkout;

    // The page's ELIGIBILITY_TIMEOUT_MS is 8s: the wait a visitor behind a cold
    // backend actually serves, stepped over on the page's own clock.
    await clock.pause();
    await clock.advance(8300);

    const seen = await checkout.look();
    const orders = orderPaints(seen);
    assert.strictEqual(orders.length, 1, 'the deadline resolved the money line, once');
    assert.strictEqual(orders[0].order.trial.show, false, 'and quotes no trial the server never confirmed');
    assert.strictEqual(orders[0].order.total, '$100.00', 'the full amount is due today');
    assert.deepStrictEqual([seen.form, seen.armed], ['ready', true], 'the pay buttons are armed, not dead');

    // The page says so once the late answer has reached it
    let heard = false;
    page.on('console', (message) => { heard ||= message.text().startsWith('Trial eligibility:'); });
    await checkout.answerEligibility(true);
    await t.waitFor(async () => {
      await clock.advance(1);
      assert.ok(heard, 'the late answer arrived');
    }, { timeout: SPAWN_TIMEOUT });

    assert.strictEqual(orderPaints(await checkout.look()).length, 1, 'and a late answer never repaints the money line the visitor already read');
  });

  test('the pay buttons stay gated until eligibility and reCAPTCHA are both in', async (t) => {
    // A brand with no reCAPTCHA: that gate settles by itself, so eligibility is the last one
    const plain = await bootCheckout(t);
    const waiting = await plain.look();
    assert.deepStrictEqual([waiting.form, waiting.armed], ['initializing', false], 'the trial answer holds the form');
    await plain.answerEligibility(false);
    await plain.until((seen) => assert.deepStrictEqual([seen.form, seen.armed], ['ready', true], 'and releases the last gate'));

    // A brand with one, its script still on the way when the trial answer is in
    let deliver;
    const script = new Promise((resolve) => { deliver = resolve; });
    const guarded = await bootCheckout(t, { siteKey: 'site-key', routes: { [RECAPTCHA]: () => script } });
    const priced = await guarded.answerEligibility(false);
    assert.deepStrictEqual([priced.form, priced.armed], ['initializing', false], 'reCAPTCHA gates the form on its own');

    deliver({ body: 'window.grecaptcha = { ready: (fn) => fn(), execute: async () => "token" };' });
    await guarded.until((seen) => assert.deepStrictEqual([seen.form, seen.armed], ['ready', true], 'both answers arm the pay buttons'));
  });

  test('the account the browser saved opens no pay button and asks the server nothing: both wait until the buyer\'s record has been read', async (t) => {
    const buyer = { uid: 'u1', email: 'buyer@brand.test' };
    const { promise: isKnown, resolve: name } = Promise.withResolvers();
    const lookup = googleAuth(buyer)[AUTH.lookup];
    const checkout = await bootCheckout(t, { holdAuth: true, routes: { [AUTH.lookup]: async (request) => { await isKnown; return lookup(request); } } });
    await checkout.call(({ omega }, saved, document) => {
      omega.storage.set('auth', saved);
      omega.auth._followAccount = (uid, land) => {
        window.landRecord = () => land({ document });
        return () => {};
      };
    }, savedAccount(new User(settledDoc(), buyer)), settledDoc());

    // From here on the page's time moves a step with each look alone, so its own deadline, which opens the
    // buttons with no answer too, does not come however long the machine takes
    await checkout.clock.pause();
    const step = (check) => async () => {
      await checkout.clock.advance(1);
      await check();
    };
    const wait = { timeout: SPAWN_TIMEOUT };
    const isAsked = () => assert.notStrictEqual(checkout.requests(ELIGIBILITY).length, 0);
    const stands = async (...expected) => {
      const { form, armed } = await checkout.look();
      assert.deepStrictEqual([form, armed], expected);
    };

    name();
    // The premise: the record is asked for, and whoever draws has the saved account
    const isTold = () => checkout.call(({ omega }) => Boolean(window.landRecord) && omega.bindings.getContext().auth?.saved === true);
    await t.waitFor(step(async () => assert.strictEqual(await isTold(), true)), wait);
    assert.strictEqual(await happensWithin(t, step(isAsked), { timeout: 750, interval: 10 }), false);
    await stands('initializing', false);

    await checkout.call(() => { window.landRecord(); });
    await t.waitFor(step(isAsked), wait);
    await Promise.all([checkout.answerEligibility(false), t.waitFor(step(() => stands('ready', true)), wait)]);
  });

  test('the warmup ping goes out as a wakeup, before auth settles', async (t) => {
    const { requests } = await bootCheckout(t, { holdAuth: true });

    await t.waitFor(() => assert.strictEqual(requests(AUTH.lookup).length, 1, 'the session is being checked'), { timeout: SPAWN_TIMEOUT });

    const [wakeup] = requests(`GET ${WAKEUP_ROUTE}`);
    assert.ok(wakeup, 'the page warms the backend at the one route every wakeup names');
    assert.strictEqual(wakeup.query.wakeup, 'true', 'through the shared client helper');
    assert.strictEqual(requests(ELIGIBILITY).length, 0, 'while nothing that needs the buyer has gone out');
  });

  test('a subscription that sells no trial asks nothing and prices itself at once', async (t) => {
    // A plan with no `trial.days` never asks the eligibility route: that would be
    // an authed round trip, plus the skeleton wait, for a question already
    // decided. A trial-less plan is a one-time buy's twin here, so
    // `noTrialToAsk()` answers it.
    const checkout = await bootCheckout(t, { product: NO_TRIAL });

    // Auth settles on its own turn, and the eligibility question waits for it,
    // so the question this test says is never asked gets every chance to be.
    const seen = await checkout.until(({ funnel }) => assert.ok(funnel.begin_checkout, 'auth is in'));

    assert.strictEqual(checkout.requests(ELIGIBILITY).length, 0, 'no eligibility question goes out for a plan that sells no trial');

    const orders = orderPaints(seen);
    assert.strictEqual(orders.length, 1, 'the money line is written once, on the same clock as the rest of the page');
    assert.strictEqual(orders[0].order.total, '$100.00', 'and it quotes the full amount due today');
    assert.strictEqual(orders[0].order.trial.show, false, 'with no trial note');
    assert.deepStrictEqual([seen.form, seen.armed], ['ready', true], 'the pay buttons arm with no wait');
  });

  test('an order priced before anyone is known to be signed in leaves the person on the page alone', async (t) => {
    // Until the session lands the client's User is a signed-out one: a paint that
    // published it would blank the email the page shows already.
    const checkout = await bootCheckout(t, { product: NO_TRIAL, holdAuth: true });

    const { paints } = await checkout.until((seen) => assert.strictEqual(orderPaints(seen).length, 1, 'the order is priced'));
    assert.strictEqual(await checkout.call(({ omega }) => omega.auth.state), null, 'the premise: no session has landed');

    assert.deepStrictEqual(paints.filter((paint) => 'auth' in paint), [], 'no paint carries the person');
    const emails = await checkout.page.$$eval('[data-omega-bind="@text auth.user.email"]', ($parts) => $parts.map(($part) => $part.textContent));
    assert.notStrictEqual(emails.length, 0, 'the premise: the page shows an email');
    assert.deepStrictEqual(emails.filter((email) => email === ''), [], 'and no email on it is empty');
  });
});
