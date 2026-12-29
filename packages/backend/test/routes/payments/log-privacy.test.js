/**
 * Test: the lines of a checkout and of the billing portal hold neither the link a buyer pays
 * on nor the address a payment provider's refusal quotes.
 *
 * The real routes on a real instance and ctx, over a project of the case's own on the
 * emulator. The providers are clouds, so the case gives their answers.
 */
const { loadHandler } = require('../../../dist/omega/libraries/load-handler.js');
const portal = loadHandler(require.resolve('../../../dist/omega/routes/payments/portal/post.js'));
const intent = loadHandler(require.resolve('../../../dist/omega/routes/payments/intent/post.js'));
const { ownFirestore } = require('../../lib/_own-firestore.js');
const { ownOmega, ownContext } = require('../../lib/_own-omega.js');
const { assertNoneHolds } = require('../../lib/_request-lines.js');
const { recordingResponse } = require('../../lib/_route-harness.js');
const { withStripe, withCoinbaseRequest } = require('../../lib/_webhook-harness.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

const UID = 'buyer-1';
const EMAIL = 'quentin.featherstone@example.com';
const NAMED = ['quentin', 'featherstone'];

const KIT = { id: 'launch-kit', name: 'Starter Library', type: 'one-time', unitAmount: { once: 4999 } };
const CONFIG = { payment: { currency: 'USD', products: [{ id: 'basic', name: 'Basic', type: 'subscription' }, KIT] } };

/** One request of the buyer, `account` laid on their record: what the route answered, and its normal lines. */
async function ask(route, { data = {}, account = {} } = {}) {
  const user = { auth: { uid: UID, email: EMAIL }, ...account };
  const { admin } = await ownFirestore({ docs: { [`users/${UID}`]: user }, authUids: [UID] });
  const omega = ownOmega({ admin, config: CONFIG });
  const res = recordingResponse();
  const { ctx, logs } = ownContext(omega, { req: { method: 'POST', headers: {}, query: {}, body: {} }, res }, { user });

  await route({ ctx, omega, user: ctx.user, data });

  return { sent: res.sent, logs };
}

describe('the lines of a payment request', () => {
  test('one the provider refuses: the line of the refusal holds the id, and none the address it quotes', async () => {
    const refusing = { customers: { search: async () => { throw new Error(`Invalid email address: ${EMAIL}`); } } };
    const account = { subscription: { product: { id: 'premium' }, status: 'active', payment: { provider: 'stripe' } } };

    const { sent, logs } = await withStripe(refusing, () => ask(portal, { account }));
    const refusal = logs.find((line) => line.startsWith('Failed to create stripe portal session'));

    assert.strictEqual(sent.code, 500);
    assert.ok(refusal?.includes(UID) && refusal.includes('Invalid email address'), `the refusal has its line: ${logs.join('\n')}`);
    assertNoneHolds(logs, NAMED);
  });

  test('a checkout: a line holds the id of its session, and none the link the buyer pays on', async () => {
    const session = { id: 'charge-1', code: 'T3STC0DE', hosted_url: 'https://pay.site.test/charges/T3STC0DE' };
    const data = { provider: 'coinbase', productId: KIT.id, frequency: null, trial: false, attribution: null, trackingConsent: null, discount: null, supplemental: {}, simulate: null };

    const { sent, logs } = await withCoinbaseRequest(async () => ({ data: session }), () => ask(intent, { data }));

    assert.deepStrictEqual([sent.code, sent.body.url], [200, session.hosted_url], 'the buyer gets the link');
    assert.ok(logs.some((line) => line.startsWith('coinbase intent created') && line.includes(session.id)), `the session has its line: ${logs.join('\n')}`);
    assertNoneHolds(logs, [session.hosted_url]);
  });
});
