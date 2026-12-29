/**
 * Test: whom OpenAI and Google Analytics are told a request is for, by the one rule of
 * `ctx.callerId`. A background job is its owner's, and one of a visitor goes out under its own
 * id, so each visitor is told apart and no address leaves the backend. What a route's visitor is
 * to OpenAI, a keyed code, is safety-identifier.test.js's.
 *
 * The jobs run over a project of the case's own (_jobs-lane.js). The two clouds are stood in for
 * at `globalThis.fetch`, the call every request ends in.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { v5: uuidv5 } = require('uuid');
const Context = require('../../dist/omega/context.js');
const { jobsLane, from, personOf } = require('../lib/_jobs-lane.js');
const { ownOmega, ownContext } = require('../lib/_own-omega.js');
const { modelServer } = require('../lib/_model-server.js');

const VISITOR = '203.0.113.7';
const OTHER_VISITOR = '198.51.100.23';
const NAMESPACE = '4bdf7a52-4f0f-4bb5-a6a8-0d2f6f0c8f5a';

/** A job that asks OpenAI, and says nothing of whom it is for. */
const asks = { essay: async ({ ctx, data }) => (await ctx.ai.request({ provider: 'openai', message: { content: `Write about ${data.topic}` } })).content };

/** The ctx of a route: the person `uid`, or the visitor at an address. */
function routeOf(omega, { uid, address = VISITOR }) {
  const exchange = { req: { method: 'POST', headers: { 'x-forwarded-for': address }, query: {}, body: {} } };

  return ownContext(omega, exchange, { user: uid && personOf(uid) }).ctx;
}

describe('whom a background job\'s request to OpenAI names', () => {
  test('is the account the job belongs to', async (t) => {
    const lane = await jobsLane(t, { work: asks });
    const requests = modelServer(t, ['Bees dance.']);

    const { status, result } = await lane.run();

    assert.deepStrictEqual([status, result], ['completed', 'Bees dance.']);
    assert.strictEqual(requests[0].body.safety_identifier, 'ada');
  });

  test('is the job\'s own id for a visitor, another one for each, and never the address', async (t) => {
    const lane = await jobsLane(t, { work: asks });
    const checks = [];
    const requests = modelServer(t, ['Bees dance.', 'Ants march.'], { moderations: checks });

    const ids = [await lane.startAsVisitor(from(VISITOR)), await lane.startAsVisitor(from(OTHER_VISITOR))];
    for (const id of ids) await lane.deliver(id);

    assert.deepStrictEqual(requests.map(({ body }) => body.safety_identifier), ids);
    const sent = JSON.stringify([requests, checks]);
    for (const address of [VISITOR, OTHER_VISITOR]) assert.ok(!sent.includes(address), `${address} went out: ${sent}`);
  });
});

describe('whom a route\'s request names', () => {
  test('to OpenAI: the person signed in by their account, and a visitor by a code of their address', async (t) => {
    const omega = ownOmega({ env: { OMEGA_ADMIN_KEY: 'admin-key-of-the-case' } });
    const requests = modelServer(t, ['Hi.', 'Hi.']);

    for (const caller of [{ uid: 'ada' }, { address: VISITOR }]) await routeOf(omega, caller).ai.request({ message: { content: 'Hello' } });

    const [person, visitor] = requests.map(({ body }) => body.safety_identifier);
    assert.strictEqual(person, 'ada');
    assert.match(visitor, /^[0-9a-f]{64}$/);
  });

  test('to Google Analytics: the person signed in by their account, and a visitor by their address', async (t) => {
    const omega = ownOmega({
      config: { analytics: { providers: { google: { id: 'G-TEST' } } } },
      env: { OMEGA_ENVIRONMENT: 'production', GCLOUD_PROJECT: undefined, GOOGLE_ANALYTICS_SECRET: 'test-secret', OMEGA_NAMESPACE: NAMESPACE },
    });
    const sent = [];
    t.mock.method(globalThis, 'fetch', async (address, { body }) => { sent.push(JSON.parse(body)); return Response.json({}); });

    for (const caller of [{ uid: 'ada' }, { address: VISITOR }]) routeOf(omega, caller).analytics.event('essay_started', {});

    await t.waitFor(() => assert.strictEqual(sent.length, 2));
    assert.deepStrictEqual(sent.map((event) => event.user_id), [uuidv5('ada', NAMESPACE), uuidv5(VISITOR, NAMESPACE)]);
  });
});

describe('ctx.callerId', () => {
  test('is the signed-in caller, else the request\'s address, else the id the context was given, else unknown', () => {
    const omega = ownOmega();
    const exchange = { req: { method: 'POST', headers: { 'x-forwarded-for': VISITOR }, query: {}, body: {} } };

    const callers = [
      ownContext(omega, exchange, { callerId: 'given', user: personOf('ada') }).ctx,
      new Context(omega, exchange, { callerId: 'given' }),
      new Context(omega, {}, { callerId: 'given' }),
      new Context(omega),
    ].map(({ callerId }) => callerId);

    assert.deepStrictEqual(callers, ['ada', VISITOR, 'given', 'unknown']);
  });
});
