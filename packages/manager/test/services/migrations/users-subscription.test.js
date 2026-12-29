/**
 * The users migration's subscription on real Firestore and Auth emulators: the payment
 * service, the plan, the trial and the extra limits of an account the old backend stored.
 * Each case reads what the server holds after a run of `users` alone. The suite fails
 * without the firebase CLI or a JVM.
 */
const assert = require('node:assert/strict');
const { stripVTControlCharacters } = require('node:util');
const { describe, test, before, after, captureConsole, needs } = require('@omega.js/devkit/test');
const { User } = require('@omega.js/account');
const { stamp } = require('@omega.js/account/stamp');
const { deepMerge } = require('@omega.js/config/merge');

const { startProjects } = require('../../lib/emulator-projects.js');
const { CREATION_TIME, brandConfig, runService, projectWith, convergedUser, noticesOf } = require('../../lib/migrations-fixtures.js');
const { OLD_BRAND } = require('../../lib/old-records.js');

const HOUR = 60 * 60;
const DAY = 24 * HOUR;

/** The stored date `seconds` from now. */
const fromNow = (seconds) => stamp(stamp().timestampUNIX + seconds);

const SIGNED_UP = stamp(CREATION_TIME);
const STARTER = { product: { id: 'starter', name: 'Starter' }, payment: { provider: 'stripe', orderId: 'order-1', resourceId: 'sub_one', startDate: stamp('2024-06-01T00:00:00.000Z') } };

/** A paid `plan` as the first schema stores it, `changes` over it. */
const paidPlan = (changes = {}) => deepMerge({
  id: 'premium',
  status: 'active',
  expires: fromNow(20 * DAY),
  trial: { activated: false },
  payment: { processor: 'paypal', orderId: 'order-9', resourceId: 'I-NINE', frequency: 'monthly', startDate: stamp('2024-06-01T00:00:00.000Z') },
}, changes);

/** An account with `subscription` over the empty one of today's schema, and `more` beside it. */
const withSubscription = (subscription, more = {}) => ({ subscription: deepMerge(convergedUser().subscription, subscription), ...more });

describe('migrations-users-subscription', { skip: needs('firebase', 'java') }, () => {
  let google;
  before(async () => { google = await startProjects('subscription'); });
  after(() => google?.stop());

  /**
   * Run `users` alone on `accounts`, by their ids, each over a converged one whose own
   * `subscription` goes: the run, and each account as it is left.
   */
  async function migrate(accounts) {
    const uids = Object.keys(accounts);
    const docs = Object.fromEntries(uids.map((uid) => {
      const { subscription, ...rest } = convergedUser(uid);
      return [`users/${uid}`, { ...rest, ...accounts[uid] }];
    }));
    const project = await projectWith(google, docs, uids);

    const result = await runService(brandConfig(OLD_BRAND), { project, options: { migration: 'users', execute: true } });

    const left = Object.fromEntries(await Promise.all(uids.map(async (uid) => [uid, await project.read(`users/${uid}`)])));
    return { result, left };
  }

  /** What `read` answers of each account left, by its id. */
  const each = (left, read) => Object.fromEntries(Object.entries(left).map(([uid, record]) => [uid, read(record)]));

  // ─── The payment service ───
  for (const [what, names, provider] of [
    ['the old name alone', { processor: 'stripe' }, 'stripe'],
    ['an empty new name beside the old one', { provider: null, processor: 'paypal' }, 'paypal'],
  ]) {
    test(`given a paid account with ${what}, the new name holds the payment service and the old one is gone`, async () => {
      const { subscription } = withSubscription(STARTER);
      delete subscription.payment.provider;
      Object.assign(subscription.payment, names);

      const { result, left } = await migrate({ 'uid-1': { subscription } });

      const { payment } = left['uid-1'].subscription;
      assert.deepStrictEqual([payment.provider, 'processor' in payment], [provider, false]);
      assert.strictEqual(result.status, 'success', 'nobody is named');
    });
  }

  test('given both names hold a payment service the newer one stays, and an old name that is null leaves none', async () => {
    const both = withSubscription(deepMerge(STARTER, { payment: { processor: 'paypal' } }));
    const free = withSubscription({ payment: { processor: null } });
    delete free.subscription.payment.provider;

    const { left } = await migrate({ both, free });

    assert.deepStrictEqual(each(left, ({ subscription }) => subscription.payment.provider), { both: 'stripe', free: null });
  });

  test('given an old payment method and no other name, one omega knows is the payment service, and any other goes', async () => {
    const paidBy = (names) => {
      const { subscription } = withSubscription(STARTER);
      delete subscription.payment.provider;
      return { subscription: { ...subscription, payment: { ...subscription.payment, ...names } } };
    };

    const { left } = await migrate({
      'known-method': paidBy({ method: 'paypal' }),
      'beside-empty-names': paidBy({ provider: null, processor: null, method: 'chargebee' }),
      'beside-a-name': paidBy({ processor: 'stripe', method: 'paypal' }),
      'no-service': paidBy({ method: 'card' }),
    });

    assert.deepStrictEqual(each(left, ({ subscription: { payment } }) => [payment.provider, 'method' in payment]), {
      'known-method': ['paypal', false], 'beside-empty-names': ['chargebee', false], 'beside-a-name': ['stripe', false], 'no-service': [null, false],
    });
  });

  // ─── A plan beside a subscription ───
  test('given a paid plan beside a subscription that never saw a payment, the person has the paid plan with its payment', async () => {
    const plan = paidPlan();

    const { result, left } = await migrate({ 'uid-1': withSubscription({}, { plan }) });

    const { product, status, expires, payment } = left['uid-1'].subscription;
    assert.deepStrictEqual({ product, status, expires }, { product: { id: 'premium', name: 'Premium' }, status: 'active', expires: plan.expires });
    assert.deepStrictEqual([payment.provider, payment.orderId, payment.resourceId], ['paypal', 'order-9', 'I-NINE']);
    assert.strictEqual('plan' in left['uid-1'], false);
    assert.strictEqual(result.status, 'success', 'nobody is named');
  });

  test('given a paid plan beside a subscription that shows a payment, the subscription stays and the plan goes', async () => {
    const stored = {
      'has-order': withSubscription({ payment: { orderId: 'order-1' } }),
      'has-provider': withSubscription({ payment: { provider: 'stripe' } }),
      'has-resource': withSubscription({ payment: { resourceId: 'sub_one' } }),
      'has-plan': withSubscription({ product: { id: 'starter', name: 'Starter' } }),
    };

    const { left } = await migrate(each(stored, (account) => ({ ...account, plan: paidPlan() })));

    assert.deepStrictEqual(each(left, ({ subscription, plan }) => ({ subscription, plan })), each(stored, ({ subscription }) => ({ subscription, plan: undefined })));
  });

  test('given an active plan that ended two days ago, or that names no end, it comes over as cancelled', async () => {
    const { expires, ...endless } = paidPlan();
    const { status, ...wordless } = paidPlan({ expires: fromNow(-2 * DAY) });

    const { left } = await migrate({ over: { plan: paidPlan({ expires: fromNow(-2 * DAY) }) }, endless: { plan: endless }, wordless: { plan: wordless } });

    const facts = { id: 'premium', status: 'cancelled' };
    assert.deepStrictEqual(each(left, ({ subscription }) => ({ id: subscription.product.id, status: subscription.status })), { over: facts, endless: facts, wordless: facts });
  });

  test('given a suspended plan, whose end the old backend set to 0 or left as it was, it stays suspended with its whole payment', async () => {
    const plans = { 'end-of-0': paidPlan({ status: 'suspended', expires: stamp(0) }), 'days-left': paidPlan({ status: 'suspended' }) };

    const { left } = await migrate(each(plans, (plan) => ({ plan })));

    const { processor, ...payment } = paidPlan().payment;
    const facts = { id: 'premium', status: 'suspended', provider: processor, ...payment };
    assert.deepStrictEqual(each(left, ({ subscription }) => {
      const { provider, orderId, resourceId, frequency, startDate } = subscription.payment;
      return { id: subscription.product.id, status: subscription.status, provider, orderId, resourceId, frequency, startDate };
    }), { 'end-of-0': facts, 'days-left': facts });
  });

  test('given an active plan that ended an hour ago, it stays active', async () => {
    const { left } = await migrate({ 'uid-1': { plan: paidPlan({ expires: fromNow(-HOUR) }) } });

    assert.strictEqual(new User(left['uid-1']).plan, 'premium');
  });

  test('given a cancelled plan with ten days left, it comes over as cancelled, and one line names the person and the date', async (t) => {
    const lines = captureConsole(t);
    const expires = fromNow(10 * DAY);

    const { left } = await migrate({ 'uid-1': { plan: paidPlan({ status: 'cancelled', expires }) } });

    assert.strictEqual(left['uid-1'].subscription.status, 'cancelled');
    const told = lines.map(stripVTControlCharacters).filter((line) => line.includes('plan of uid-1: cancelled with days left until '));
    assert.strictEqual(told.length, 1, lines.join('\n'));
    assert.ok(told[0].includes(expires.timestamp.slice(0, 10)), told[0]);
    assert.ok(told[0].includes(', and it ends now. Set it by hand if they should keep it'), told[0]);
  });

  test('given a plan that is a plain text, it goes, and one line tells of it', async (t) => {
    const lines = captureConsole(t);

    const { left } = await migrate({ 'uid-1': withSubscription({}, { plan: 'premium' }) });

    assert.strictEqual('plan' in left['uid-1'], false);
    assert.strictEqual(noticesOf(lines, 'uid-1').filter((line) => line.includes('premium')).length, 1, lines.join('\n'));
  });

  // ─── An older name beside a newer one ───
  test('given an old plan id beside the free product, the person has that plan, and one line names them and both plans', async (t) => {
    const lines = captureConsole(t);
    const { product, ...paid } = STARTER;
    const old = { id: 'premium', product: { id: 'basic', name: 'Basic' } };

    const { left } = await migrate({ 'with-order': withSubscription({ ...paid, ...old }), 'no-payment': withSubscription(old), 'beside-a-plan': withSubscription(old, { plan: paidPlan({ id: 'starter' }) }) });

    const premium = { id: 'premium', name: 'Premium' };
    assert.deepStrictEqual(each(left, ({ subscription }) => subscription.product), { 'with-order': premium, 'no-payment': premium, 'beside-a-plan': premium });
    for (const uid of Object.keys(left)) {
      const told = noticesOf(lines, uid).filter((line) => line.includes(uid) && line.includes('premium') && line.includes('basic'));
      assert.strictEqual(told.length, 1, `${uid}\n${lines.join('\n')}`);
    }
  });

  test('given an old plan id beside a paid product, the product stays, and one line names a paid plan that went', async (t) => {
    const lines = captureConsole(t);
    const beside = (id) => withSubscription(deepMerge(STARTER, { id, product: { id: 'pro', name: 'Pro' } }));

    const { left } = await migrate({ another: beside('starter'), 'the-same': beside('pro'), free: beside('basic') });

    for (const [uid, { subscription }] of Object.entries(left)) {
      assert.deepStrictEqual([subscription.product, 'id' in subscription], [{ id: 'pro', name: 'Pro' }, false], uid);
    }
    const told = Object.keys(left).flatMap((uid) => noticesOf(lines, uid).filter((line) => line.includes('plan of ')));
    assert.strictEqual(told.length, 1, lines.join('\n'));
    assert.deepStrictEqual(['plan of another', '"pro"', '"starter" goes'].filter((words) => !told[0].includes(words)), [], told[0]);
  });

  test('given an old plan id and no product, the product is that plan', async () => {
    const { subscription } = withSubscription(STARTER);
    delete subscription.product;

    const { left } = await migrate({ 'uid-1': { subscription: { ...subscription, id: 'starter' } } });

    assert.strictEqual(left['uid-1'].subscription.product.id, 'starter');
  });

  for (const trial of [{ activated: false, claimed: true }, { activated: true, claimed: false }]) {
    test(`given a trial that is ${JSON.stringify(trial)}, the person has had one`, async () => {
      const { left } = await migrate({ 'uid-1': withSubscription({ trial }) });

      assert.strictEqual(left['uid-1'].subscription.trial.claimed, true);
    });
  }

  // ─── Who has paid ───
  test('given a free account that says cancelled and paid since its first day, it is active and has never paid', async () => {
    const free = { status: 'cancelled', payment: { startDate: SIGNED_UP } };

    const { left } = await migrate({ 'plan-alone': { plan: { id: 'basic', ...free } }, 'subscription-alone': withSubscription(free) });

    const facts = { status: 'active', everPaid: false };
    assert.deepStrictEqual(each(left, (record) => ({ status: record.subscription.status, everPaid: new User(record).everPaid })), { 'plan-alone': facts, 'subscription-alone': facts });
  });

  test('given the free plan with an id at a payment service, its status and its start of payment stay', async () => {
    const paid = { status: 'cancelled', payment: { resourceId: 'sub_one', startDate: SIGNED_UP } };

    const { left } = await migrate({ 'uid-1': withSubscription(paid) });

    const { status, payment } = left['uid-1'].subscription;
    assert.deepStrictEqual([status, payment.startDate], ['cancelled', SIGNED_UP]);
  });

  // ─── What a person pays ───
  /** A paid account as it stood before amounts were whole numbers: `payment` and `discount` over one with none of today's names. */
  const oldAmounts = (payment, discount = {}) => {
    const { subscription } = withSubscription(STARTER);
    for (const name of ['unitAmount', 'currency']) delete subscription.payment[name];
    delete subscription.discount.unitAmount;
    return { subscription: { ...subscription, payment: { ...subscription.payment, ...payment }, discount: { ...subscription.discount, ...discount } } };
  };

  /** What an account pays and has off, and which old name of an amount it still has. */
  const amountsOf = ({ subscription: { payment, discount } }) => ({
    pays: payment.unitAmount, currency: payment.currency, off: discount.unitAmount, old: [...('price' in payment ? ['price'] : []), ...('amount' in discount ? ['amount'] : [])],
  });

  test('given an account that pays 9.99 with 10 off, both are whole numbers of dollars and the old names are gone; an audit writes nothing, and a second run finds nothing to do', async () => {
    const { subscription, ...rest } = convergedUser();
    const project = await projectWith(google, { 'users/uid-1': { ...rest, ...oldAmounts({ price: 9.99 }, { valid: true, code: 'WELCOME10OFF', amount: 10 }) } }, ['uid-1']);
    const run = (options) => runService(brandConfig(OLD_BRAND), { project, options: { migration: 'users', ...options } });

    await run({});
    assert.deepStrictEqual(project.writes(), []);

    await run({ execute: true });
    assert.deepStrictEqual(amountsOf(await project.read('users/uid-1')), { pays: 999, currency: 'USD', off: 1000, old: [] });

    await run({ execute: true });
    assert.deepStrictEqual(project.writes(), ['users/uid-1']);
  });

  test('given both names of a price, the new one stays unless it is empty and the old one is worth something', async () => {
    const { left } = await migrate({ newer: oldAmounts({ price: 9.99, unitAmount: 1900, currency: 'USD' }), empty: oldAmounts({ price: 9.99, unitAmount: 0, currency: null }) });

    assert.deepStrictEqual(each(left, (record) => amountsOf(record).pays), { newer: 1900, empty: 999 });
    assert.deepStrictEqual(each(left, (record) => amountsOf(record).old), { newer: [], empty: [] });
  });

  test('given an account that never paid, its price is 0 and it has no currency', async () => {
    const free = oldAmounts({ price: 0, provider: null, orderId: null, resourceId: null, startDate: stamp(0) }, { amount: 0 });
    free.subscription.product = { id: 'basic', name: 'Basic' };

    const { left } = await migrate({ 'uid-1': free });

    assert.deepStrictEqual(amountsOf(left['uid-1']), { pays: 0, currency: null, off: 0, old: [] });
  });

  test('given a price that is no amount, the person is named, both amounts of the account stay as they are, and the next account is converted', async (t) => {
    const lines = captureConsole(t);

    const { left } = await migrate({ broken: oldAmounts({ price: 'ten' }, { valid: true, code: 'WELCOME10OFF', amount: 10 }), sound: oldAmounts({ price: 9.99 }) });

    assert.ok(noticesOf(lines, 'broken').some((line) => line.includes('ten')), lines.join('\n'));
    const { payment, discount } = left.broken.subscription;
    assert.deepStrictEqual([payment.price, discount.amount], ['ten', 10]);
    assert.strictEqual(amountsOf(left.sound).pays, 999);
  });

  // ─── The extra limits of one person ───
  test('given a stored limit above the plan\'s own, it is an extra limit and the old field is gone', async () => {
    const { left } = await migrate({
      higher: withSubscription({ ...STARTER, limits: { credits: 5000 } }),
      unlimited: withSubscription({ ...STARTER, limits: { credits: -1 } }),
      'of-a-plan-that-goes': withSubscription(STARTER, { plan: paidPlan({ id: 'starter', limits: { credits: 5000 } }) }),
    });

    assert.deepStrictEqual(each(left, ({ usage }) => usage.overrides), { higher: { credits: 5000 }, unlimited: { credits: -1 }, 'of-a-plan-that-goes': { credits: 5000 } });
    assert.deepStrictEqual(Object.values(left).filter(({ subscription, plan }) => plan || 'limits' in subscription), []);
  });

  test('given a stored limit that is the plan\'s own or below it, ended or not, no extra limit is written', async () => {
    const { left } = await migrate({
      equal: withSubscription({ ...STARTER, limits: { credits: 100 } }),
      below: withSubscription({ ...STARTER, limits: { credits: 50 } }),
      'below-unlimited': withSubscription(deepMerge(STARTER, { product: { id: 'pro', name: 'Pro' }, limits: { credits: 5000 } })),
      ended: withSubscription({ ...STARTER, status: 'cancelled', limits: { credits: 100 } }),
    });

    assert.deepStrictEqual(each(left, ({ usage }) => usage.overrides ?? {}), { equal: {}, below: {}, 'below-unlimited': {}, ended: {} });
  });

  test('given an empty limit beside one of a plan that goes, the plan\'s is the extra limit', async () => {
    const { left } = await migrate({ 'uid-1': withSubscription({ ...STARTER, limits: { credits: null } }, { plan: paidPlan({ id: 'starter', limits: { credits: 9000 } }) }) });

    assert.deepStrictEqual(left['uid-1'].usage.overrides, { credits: 9000 });
  });

  test('given a limit that is a word, it is no extra limit, and one line names it', async (t) => {
    const lines = captureConsole(t);

    const { left } = await migrate({ 'uid-1': withSubscription({ ...STARTER, limits: { credits: 'unlimited' } }) });

    assert.deepStrictEqual(left['uid-1'].usage.overrides ?? {}, {});
    assert.strictEqual(noticesOf(lines, 'uid-1').filter((line) => line.includes('credits') && line.includes('unlimited')).length, 1, lines.join('\n'));
  });

  test('given an extra limit in both places, today\'s stays', async () => {
    const { left } = await migrate({ 'uid-1': withSubscription({ ...STARTER, limits: { credits: 5000 } }, { usage: { overrides: { credits: 300 } } }) });

    assert.deepStrictEqual(left['uid-1'].usage.overrides, { credits: 300 });
  });

  test('given a limit on a name the config does not count, a perk\'s too, one line each names it, the person and the number', async (t) => {
    const lines = captureConsole(t);

    await migrate({ 'uid-1': withSubscription({ ...STARTER, limits: { devices: 7, support: 3 } }) });

    const told = lines.map(stripVTControlCharacters);
    for (const words of ['limit devices of uid-1: 7', 'limit support of uid-1: 3']) {
      assert.strictEqual(told.filter((line) => line.includes(`${words} is dropped, the config counts no feature of that name`)).length, 1, told.join('\n'));
    }
  });
});
