/**
 * The payment-amounts migration on a real Firestore emulator: every amount of an order,
 * an intent and a dispute becomes a whole number in the smallest unit of its currency
 * under `unitAmount`, with its currency beside it. An account's amounts are
 * users-subscription.test.js's. The suite fails without the firebase CLI or a JVM.
 */
const assert = require('node:assert/strict');
const { describe, test, before, after, captureConsole, needs } = require('@omega.js/devkit/test');

const { startProjects } = require('../../lib/emulator-projects.js');
const { brandConfig, runService, projectWith, noticesOf } = require('../../lib/migrations-fixtures.js');

/** An order as it stood before amounts were whole numbers, with a price of 9.99. */
const oldOrder = (id, payment = { price: 9.99 }) => ({
  id, owner: 'uid-1', type: 'subscription', unified: { payment: { provider: 'stripe', ...payment } }, discount: null, requests: { cancellation: null, refund: null },
});

/** An order with each of its five old amounts, the one of the refund a text. */
const REFUNDED = {
  ...oldOrder('refunded', { price: 9.99, refund: { amount: '9.99', currency: 'USD', reason: null } }),
  discount: { code: 'WELCOME10OFF', amount: 10, duration: 'once' },
  requests: { cancellation: null, refund: { amount: 4.5, reason: 'Too slow' }, winback: { discount: { code: 'WINBACK5OFF', amount: 5, duration: 'once' } } },
};

/** A value and whether its old name is gone, off the object that holds it. */
const turned = (holder, old) => ({ unitAmount: holder.unitAmount, isOldGone: !(old in holder) });
const now = (unitAmount) => ({ unitAmount, isOldGone: true });

describe('migrations-payment-amounts', { skip: needs('firebase', 'java') }, () => {
  let google;
  before(async () => { google = await startProjects('payment-amounts'); });
  after(() => google?.stop());

  const run = (project, options = { execute: true }) => runService(brandConfig(), { project, options: { migration: 'payment-amounts', ...options } });

  /** Convert `orders`, by their ids: the run, its project, and the `unified.payment` each is left with. */
  async function convert(orders) {
    const project = await projectWith(google, Object.fromEntries(orders.map((order) => [`payments-orders/${order.id}`, order])));
    const result = await run(project);
    const left = await Promise.all(orders.map(async ({ id }) => [id, (await project.read(`payments-orders/${id}`)).unified.payment]));
    return { result, project, left: Object.fromEntries(left) };
  }

  test('each of an order\'s five old amounts is a whole number under its new name, the refund\'s text too, and nothing else of the order moves', async () => {
    const project = await projectWith(google, { 'payments-orders/refunded': REFUNDED });

    const result = await run(project);

    assert.strictEqual(result.status, 'success', result.reason);
    const { unified: { payment }, discount, requests, ...rest } = await project.read('payments-orders/refunded');
    assert.deepStrictEqual({
      price: turned(payment, 'price'),
      refund: turned(payment.refund, 'amount'),
      discount: turned(discount, 'amount'),
      refundRequest: turned(requests.refund, 'amount'),
      winback: turned(requests.winback.discount, 'amount'),
    }, { price: now(999), refund: now(999), discount: now(1000), refundRequest: now(450), winback: now(500) });
    assert.deepStrictEqual(
      [payment.provider, discount.code, discount.duration, requests.refund.reason, requests.winback.discount.code, requests.cancellation],
      ['stripe', 'WELCOME10OFF', 'once', 'Too slow', 'WINBACK5OFF', null],
    );
    assert.deepStrictEqual(rest, { id: 'refunded', owner: 'uid-1', type: 'subscription' });
  });

  test('an intent\'s code and a dispute\'s alert are turned alike, and what a dispute gave back, in cents already, stays', async () => {
    const match = { chargeId: 'ch_1', amountRefunded: 50000, currency: 'usd' };
    const project = await projectWith(google, {
      'payments-intents/intent-1': { id: 'intent-1', owner: 'uid-1', discount: { code: 'WELCOME10OFF', amount: 10, duration: 'once' } },
      'payments-disputes/alert-1': { id: 'alert-1', owner: 'uid-1', alert: { id: 'alert-1', amount: 500 }, match },
    });

    await run(project);

    const { discount } = await project.read('payments-intents/intent-1');
    const { alert, match: left } = await project.read('payments-disputes/alert-1');
    assert.deepStrictEqual([turned(discount, 'amount'), turned(alert, 'amount')], [now(1000), now(50000)]);
    assert.deepStrictEqual(left, match);
  });

  test('an amount from before gets its currency beside it, dollars where the record names none, and one that names its own is read by it', async () => {
    const yen = { price: 1000, currency: 'JPY' };
    const { project, left } = await convert([oldOrder('nameless'), oldOrder('in-yen', yen), REFUNDED]);
    await project.seed('payments-disputes/alert-1', { id: 'alert-1', owner: null, alert: { id: 'alert-1', amount: 500 }, match: null });
    await run(project);

    assert.deepStrictEqual([left.nameless.unitAmount, left.nameless.currency], [999, 'USD']);
    assert.deepStrictEqual([left['in-yen'].unitAmount, left['in-yen'].currency], [1000, 'JPY']);
    assert.strictEqual((await project.read('payments-orders/refunded')).requests.refund.currency, 'USD');
    assert.strictEqual((await project.read('payments-disputes/alert-1')).alert.currency, 'USD');
  });

  test('of an old and a new name side by side the new one stays, unless it is empty and the old one is worth something', async () => {
    const { left } = await convert([
      oldOrder('newer', { price: 9.99, unitAmount: 1900, currency: 'USD' }),
      oldOrder('empty', { price: 9.99, unitAmount: 0 }),
    ]);

    assert.deepStrictEqual([turned(left.newer, 'price'), turned(left.empty, 'price')], [now(1900), now(999)]);
  });

  test('a price of 0 is 0, one of null is null, and an order that never had one has none', async () => {
    const { left } = await convert([oldOrder('free', { price: 0 }), oldOrder('unknown', { price: null }), oldOrder('without', {})]);

    assert.deepStrictEqual([turned(left.free, 'price'), turned(left.unknown, 'price')], [now(0), now(null)]);
    assert.strictEqual('unitAmount' in left.without, false);
  });

  test('a value that is no amount is named with its record, whose amounts all stay as they are, and the other records are written', async (t) => {
    const lines = captureConsole(t);
    const broken = { ...oldOrder('broken', { price: 'ten' }), discount: { code: 'WELCOME10OFF', amount: 10, duration: 'once' } };

    const { project, left } = await convert([broken, oldOrder('sound')]);

    assert.ok(noticesOf(lines, 'broken').some((line) => line.includes('ten')), lines.join('\n'));
    assert.deepStrictEqual(await project.read('payments-orders/broken'), broken);
    assert.deepStrictEqual(turned(left.sound, 'price'), now(999));
  });

  test('the amount of a dispute\'s alert, stored as the alert service sent it, is rounded to its currency\'s digits, and an order\'s price that long stays hand work', async (t) => {
    const lines = captureConsole(t);
    const alert = (id, amount) => ({ id, owner: null, alert: { id, ...amount }, match: null });
    const project = await projectWith(google, {
      'payments-disputes/in-dollars': alert('in-dollars', { amount: 128.44000001 }),
      'payments-disputes/in-yen': alert('in-yen', { amount: 1284.4, currency: 'JPY' }),
      'payments-orders/too-long': oldOrder('too-long', { price: 9.9900001 }),
    });

    await run(project);

    const left = await Promise.all(['in-dollars', 'in-yen'].map(async (id) => turned((await project.read(`payments-disputes/${id}`)).alert, 'amount')));
    assert.deepStrictEqual(left, [now(12844), now(1284)]);
    assert.deepStrictEqual(await project.read('payments-orders/too-long'), oldOrder('too-long', { price: 9.9900001 }));
    assert.ok(noticesOf(lines, 'too-long').some((line) => line.includes('9.9900001')), lines.join('\n'));
  });

  test('an audit writes nothing, and a second run finds nothing to do', async () => {
    const project = await projectWith(google, { 'payments-orders/refunded': REFUNDED, 'payments-orders/order-1': oldOrder('order-1') });

    await run(project, {});
    assert.deepStrictEqual(project.writes(), []);

    await run(project);
    await run(project);
    assert.deepStrictEqual(project.writes().sort(), ['payments-orders/order-1', 'payments-orders/refunded'], 'one write for each, and none by the second run');
  });
});
