/**
 * Test: POST /user/data-request stamps its record with one whole second, so a
 * request's `created` never reads later than its `updated`.
 *
 * The real route on a real instance, over a project of the case's own on the
 * emulator. Its confirmation email is captured, as every testing send is.
 */
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, mkTmp } = require('@omega.js/backend/test');
const { loadHandler } = require('../../../dist/omega/libraries/load-handler.js');
const post = loadHandler(require.resolve('../../../dist/omega/routes/user/data-request/post.js'));
const { ownFirestore } = require('../../lib/_own-firestore.js');
const { ownOmega, ownContext } = require('../../lib/_own-omega.js');
const { recordingResponse } = require('../../lib/_route-harness.js');

const USER = { auth: { uid: '_test-data-request', email: 'data-request@test.dev' } };

describe('POST /user/data-request', () => {
  test('a request made late in a second has its created and its updated on that second', async (t) => {
    const own = await ownFirestore();
    const omega = ownOmega({ admin: own.admin, cwd: path.join(mkTmp('omega-data-request-'), 'dist'), env: { TEST_EXTENDED_MODE: undefined } });
    const res = recordingResponse();
    t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-03-05T12:00:00.700Z') });
    const { ctx } = ownContext(omega, { req: { method: 'POST', headers: {}, query: {}, body: {} }, res }, { user: USER });

    await post({ ctx, omega, user: ctx.user, data: { confirmed: true } });

    assert.strictEqual(res.sent.code, 200, JSON.stringify(res.sent.body));
    const { metadata } = await own.read(`data-requests/${res.sent.body.request.id}`);
    const second = { timestamp: '2026-03-05T12:00:00.000Z', timestampUNIX: 1772712000 };
    assert.deepStrictEqual({ created: metadata.created, updated: metadata.updated }, { created: second, updated: second });
  });
});
