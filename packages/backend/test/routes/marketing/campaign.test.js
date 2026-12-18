/**
 * Test: POST /marketing/campaign: Send a marketing campaign (Single Send)
 *
 * Normal mode: creates campaign doc in Firestore, verifies structure
 * Extended mode (TEST_EXTENDED_MODE=true): sends a real test campaign via SendGrid/Beehiiv
 *   targeting the test_admin segment (hello@itwcreativeworks.com only)
 * In-process: the real handler on an instance of the case's own, its Firestore the case's
 *   own on the emulator, for an immediate send the ten-minute job runs beside and one that fails
 */
const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, assertError, applyEnv } = require('@omega.js/backend/test');
const { loadHandler } = require('../../../dist/omega/libraries/load-handler.js');
const { validate } = require('../../../dist/omega/helpers/schema.js');
const { fakeProviderApi, PROVIDER_KEYS, withProviderApi, campaignCtx } = require('../../lib/_campaign-harness.js');
const { ownFirestore } = require('../../lib/_own-firestore.js');
const { ownOmega, ownContext } = require('../../lib/_own-omega.js');
const { recordingResponse } = require('../../lib/_route-harness.js');

const ROUTES = Object.fromEntries(['post', 'put'].map((method) => [method.toUpperCase(), {
  route: loadHandler(require.resolve(`../../../dist/omega/routes/marketing/campaign/${method}.js`)),
  schema: loadHandler(require.resolve(`../../../dist/omega/schemas/marketing/campaign/${method}.js`)),
}]));
const cron = loadHandler(require.resolve('../../../dist/omega/events/cron/frequent/marketing-campaigns.js'));

applyEnv(PROVIDER_KEYS);

const ADMIN = { auth: { uid: '_test-campaign-route-admin', email: 'admin@acme.test' }, roles: { admin: true } };

/**
 * /marketing/campaign served in-process: the real schema resolves the input and the
 * real handler answers it, a throw answered with its own code as the pipeline answers one.
 * @param {object} omega - The instance
 * @param {object} input - The request body
 * @param {string} [method] - POST creates, PUT edits
 * @returns {Promise<{code: number, body: *}>} What the route answered
 */
async function requestCampaign(omega, input, method = 'POST') {
  const { route, schema } = ROUTES[method];
  const res = recordingResponse();
  const { ctx } = ownContext(omega, { req: { method, headers: {}, query: {}, body: input }, res }, { user: ADMIN });
  const { data, error } = validate(schema(), input);

  assert.strictEqual(error, undefined, 'the input is one the route takes');
  await route({ ctx, omega, user: ctx.user, data, analytics: ctx.analytics }).catch((e) => ctx.respond(e, { code: e.code }));

  return res.sent;
}

/** Every campaign in a project of the case's own. */
async function campaignsOf(own) {
  return [...(await own.all())].filter(([docPath]) => docPath.startsWith('marketing-campaigns/')).map(([, data]) => data);
}

describe('Marketing campaign (POST create + send)', () => {
  const state = {};

  test('send-test-campaign', { skip: !process.env.TEST_EXTENDED_MODE
    ? 'TEST_EXTENDED_MODE not set (real provider send)'
    : false }, async (t) => {
    const http = (await emulator()).http.as('admin');
    t.after(async () => {
      if (state.campaignId) {
        console.log(`Campaign ID: ${state.campaignId}`);
      }
      if (state.sendgridId) {
        console.log(`SendGrid Single Send ID: ${state.sendgridId}`);
      }
    });

    const response = await http.post('omega/marketing/campaign', {
      name: '@omega.js/backend Test Campaign',
      subject: 'Test Marketing Email',
      template: 'card',
      data: {
        content: {
          title: 'Test Marketing Email',
          message: 'This is a **test marketing email** sent from the @omega.js/backend test suite.\n\nIf you received this, the SendGrid Single Send pipeline is working correctly.',
          button: { text: 'Visit Dashboard →', url: '{brand.url}' },
        },
      },
      test: true,
      sendAt: 'now',
    });

    assertSuccess(response, 'Campaign creation should succeed');
    assert.notStrictEqual(response.data.id, undefined, 'Response should contain campaign ID');
    assert.notStrictEqual(response.data.providers, undefined, 'Response should contain provider results');

    const providers = response.data.providers || {};

    console.log('Campaign results:', JSON.stringify(providers, null, 2));

    if (providers.campaigns) {
      state.sendgridId = providers.campaigns.id;

      assert.strictEqual(response.data.providers.campaigns.success, true, `SendGrid should succeed. Error: ${providers.campaigns.error || 'none'}`);
    }

    if (providers.newsletter) {
      assert.notStrictEqual(response.data.providers.newsletter, undefined, 'Should have Beehiiv result');
    }

    state.campaignId = response.data.id;
  });

  test('create-future-campaign-is-pending', async () => {
    const { firestore } = await emulator();
    const http = (await emulator()).http.as('admin');
    // Future sendAt → campaign is saved as 'pending' for cron pickup, not sent immediately
    const futureDate = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

    const response = await http.post('omega/marketing/campaign', {
      name: 'Future Campaign',
      subject: 'Future Subject',
      content: 'Future content',
      test: true,
      sendAt: futureDate,
    });

    assertSuccess(response, 'Future campaign creation should succeed');
    assert.notStrictEqual(response.data.id, undefined, 'Response should contain campaign ID');
    assert.strictEqual(response.data.status, 'pending', 'Future campaign should be pending');

    const doc = await firestore.get(`marketing-campaigns/${response.data.id}`);
    assert.ok(doc, 'Campaign doc should exist in Firestore');
    assert.strictEqual(doc.status, 'pending', 'Firestore doc status should be pending');
    assert.strictEqual(doc.settings.name, 'Future Campaign', 'Name should match input');
    assert.strictEqual(response.data.providers, null, 'Future campaign should not have provider results');
  });

  test('captured-push-campaign-is-sent', { skip: process.env.TEST_EXTENDED_MODE
    ? 'TEST_EXTENDED_MODE sends for real'
    : false }, async () => {
    const { firestore, http } = await emulator();
    const owner = 'campaign-route-push-owner';

    for (const token of ['campaign-route-push-a', 'campaign-route-push-b']) {
      await firestore.set(`notifications/${token}`, { token, owner, tags: [] });
    }

    const response = await http.as('admin').post('omega/marketing/campaign', {
      name: 'Captured Push Campaign',
      subject: 'The emulator captures it',
      type: 'push',
      sendAt: 'now',
      filters: { owner },
    });

    assertSuccess(response, 'Push campaign creation should succeed');

    const doc = await firestore.get(`marketing-campaigns/${response.data.id}`);

    assert.strictEqual(doc.results.push.captured, 2, 'Each of the owner\'s tokens is captured');
    assert.strictEqual(doc.status, 'sent', 'A captured push campaign is a success');
  });

  test('push-campaign-that-reached-nobody-is-failed', async () => {
    const { firestore, http } = await emulator();
    const response = await http.as('admin').post('omega/marketing/campaign', {
      name: 'Push Campaign To Nobody',
      subject: 'Its owner has no token',
      type: 'push',
      sendAt: 'now',
      filters: { owner: 'campaign-route-push-no-token-owner' },
    });

    assertSuccess(response, 'Push campaign creation should succeed');

    const doc = await firestore.get(`marketing-campaigns/${response.data.id}`);

    assert.strictEqual(doc.status, 'failed', 'The stored campaign is failed');
    assert.strictEqual(response.data.status, 'failed', 'and the answer says the same');
  });

  test('campaign-rejects-raw-content-html', async () => {
    const http = (await emulator()).http.as('admin');
    // The raw-HTML passthrough is internal-caller only: an admin (or the MCP
    // create_campaign tool it fronts) must not bypass the escaped lane.
    const response = await http.post('omega/marketing/campaign', {
      name: 'Raw HTML Campaign',
      subject: 'Should fail',
      test: true,
      data: { content: { html: '<img src=x onerror="alert(1)">' } },
    });

    assertError(response, 400, 'data.content.html should be rejected with a 400');
  });

  test('campaign-doc-cannot-carry-caller-content-html', async () => {
    const { firestore } = await emulator();
    const http = (await emulator()).http.as('admin');
    // The cron sender reads contentHtml / data.content.html AHEAD of the escaped
    // renderer, so neither may land in the stored doc from a caller: the schema
    // strips the undeclared top-level contentHtml, and the handler's
    // internalOnlyFieldFault() rejects data.content.html outright.
    const futureDate = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

    const response = await http.post('omega/marketing/campaign', {
      name: 'Raw HTML Persistence Probe',
      subject: 'Probe',
      contentHtml: '<img src=x onerror=alert(1)>',
      test: true,
      sendAt: futureDate,
    });

    assertSuccess(response, 'A campaign carrying only the stripped field should still create');

    const doc = await firestore.get(`marketing-campaigns/${response.data.id}`);

    assert.ok(doc, 'Campaign doc should exist in Firestore');
    assert.strictEqual(doc.settings.contentHtml, undefined, 'Caller-supplied contentHtml persisted into the stored campaign doc');
    assert.ok(!JSON.stringify(doc).includes('onerror'), 'Raw HTML payload persisted into the stored campaign doc');
  });

  test('campaign-requires-admin', async () => {
    const http = (await emulator()).http.as('user');
    const response = await http.post('omega/marketing/campaign', {
      name: 'Unauthorized Campaign',
      subject: 'Should fail',
      content: 'Should fail',
    });

    assertError(response, 403, 'Non-admin should get 403');
  });

  test('campaign-requires-auth', async () => {
    const { http } = await emulator();
    const response = await http.post('omega/marketing/campaign', {
      name: 'Unauthenticated Campaign',
      subject: 'Should fail',
      content: 'Should fail',
    });

    assertError(response, 401, 'Unauthenticated should get 401');
  });
});

describe('Marketing campaign (an immediate send is the route\'s alone)', () => {
  test('the ten-minute job sends nothing while an immediate campaign from the route is still sending', async () => {
    const own = await ownFirestore();
    const api = fakeProviderApi();
    const answer = api.fetch;
    const reached = Promise.withResolvers();
    const held = Promise.withResolvers();
    let holding = true;

    // The route's own send holds at SendGrid until the job has run
    api.fetch = async (address, init = {}) => {
      if (holding && String(init.method).toUpperCase() === 'POST' && new URL(address).pathname.endsWith('/marketing/singlesends')) {
        holding = false;
        reached.resolve();
        await held.promise;
      }

      return answer(address, init);
    };

    await withProviderApi(api, async () => {
      const { ctx, logs } = campaignCtx({ admin: own.admin });
      const sending = requestCampaign(ctx.omega, {
        name: '[TEST] Sent now',
        subject: 'Sent now',
        template: 'card',
        data: { content: { title: 'Hi', message: 'Hello' } },
        providers: ['campaigns'],
        sendAt: 'now',
      });

      try {
        const first = await Promise.race([reached.promise.then(() => 'reached'), sending.then(() => 'answered')]);

        assert.strictEqual(first, 'reached', 'the route\'s send reached SendGrid before it answered');
        await cron({ ctx, omega: ctx.omega });

        assert.strictEqual(api.singleSends().length, 0, `the job sends nothing of it; the job logged: ${logs.join(' | ').slice(0, 3000)}`);
      } finally {
        held.resolve();
      }

      const answered = await sending;

      assert.strictEqual(answered.code, 200, `the route answers its send; it answered ${JSON.stringify(answered)}`);
      assert.strictEqual(api.singleSends().length, 1, 'the route\'s own send goes out');
    });
  });

  test('an immediate push campaign on a brand with no url is stored failed and answered 400', async () => {
    const own = await ownFirestore();
    // A push is sent by FCM, which a testing run captures
    const omega = ownOmega({ admin: own.admin, config: { brand: { id: 'acme', name: 'Acme' } }, env: { TEST_EXTENDED_MODE: undefined } });

    const answered = await requestCampaign(omega, {
      name: '[TEST] Push with no url',
      subject: 'Its brand has no url',
      type: 'push',
      sendAt: 'now',
      filters: { owner: '_test-campaign-route-no-url-owner' },
    });
    const campaigns = await campaignsOf(own);

    assert.strictEqual(answered.code, 400, `the route answers 400; it answered ${JSON.stringify(answered)}`);
    assert.strictEqual(campaigns.length, 1, 'the campaign was stored');
    assert.strictEqual(campaigns[0].status, 'failed', 'as failed');
    assert.match(String(campaigns[0].error), /brand\.url/, 'with the message naming the missing key');
  });
});

describe('Marketing campaign (the send time is stored in UTC)', () => {
  test('a send time with no offset is read as UTC, wherever the machine sits', async (t) => {
    // The zone belongs to the whole process, so the case sets it and puts it back
    t.after(applyEnv({ TZ: 'America/Los_Angeles' }));
    const own = await ownFirestore();
    const omega = ownOmega({ admin: own.admin, config: { brand: { id: 'acme', name: 'Acme' } } });

    const answered = await requestCampaign(omega, {
      name: '[TEST] Scheduled with no offset',
      subject: 'Due at three in the morning, UTC',
      content: 'Scheduled content',
      sendAt: '2099-01-01T03:00:00',
    });
    const campaigns = await campaignsOf(own);

    assert.strictEqual(answered.code, 200, `the route answers 200; it answered ${JSON.stringify(answered)}`);
    assert.strictEqual(campaigns[0].status, 'pending', 'a future campaign waits for the cron');
    assert.strictEqual(campaigns[0].sendAt, 4070919600, 'due at 2099-01-01T03:00:00Z, never three in the morning in Los Angeles');
  });

  test('an unreadable send time is answered 400 and nothing is stored or sent', async () => {
    const own = await ownFirestore();
    const omega = ownOmega({ admin: own.admin, config: { brand: { id: 'acme', name: 'Acme' } } });

    const answered = await requestCampaign(omega, {
      name: '[TEST] Unreadable send time',
      subject: 'Never sent now',
      content: 'Scheduled content',
      sendAt: 'next tuesday',
    });

    assert.strictEqual(answered.code, 400, `the route answers 400; it answered ${JSON.stringify(answered)}`);
    assert.match(JSON.stringify(answered.body), /next tuesday/, 'naming the value it could not read');
    assert.deepStrictEqual(await campaignsOf(own), [], 'and no campaign was stored');
  });
});

describe('Marketing campaign (PUT edits only what it names)', () => {
  test('an edit of only the subject keeps the stored send time and type', async () => {
    const own = await ownFirestore({ docs: {
      'marketing-campaigns/_test-put-subject-only': { status: 'pending', sendAt: 4070919600, type: 'push', settings: { name: '[TEST] Edited', subject: 'Before' } },
    } });
    const omega = ownOmega({ admin: own.admin, config: { brand: { id: 'acme', name: 'Acme' } } });

    const answered = await requestCampaign(omega, { id: '_test-put-subject-only', subject: 'After' }, 'PUT');
    const [campaign] = await campaignsOf(own);

    assert.strictEqual(answered.code, 200, `the route answers 200; it answered ${JSON.stringify(answered)}`);
    assert.strictEqual(campaign.settings.subject, 'After', 'the subject is edited');
    assert.strictEqual(campaign.sendAt, 4070919600, 'the campaign is never made due now');
    assert.strictEqual(campaign.type, 'push', 'and stays the type it was');
  });

  test('an edit of only the subject keeps a campaign sending to the whole list', async () => {
    const own = await ownFirestore({ docs: {
      'marketing-campaigns/_test-put-keeps-all': { status: 'pending', sendAt: 4070919600, type: 'email', settings: { name: '[TEST] To all', subject: 'Before', all: true } },
    } });
    const omega = ownOmega({ admin: own.admin, config: { brand: { id: 'acme', name: 'Acme' } } });

    const answered = await requestCampaign(omega, { id: '_test-put-keeps-all', subject: 'After' }, 'PUT');
    const [campaign] = await campaignsOf(own);

    assert.strictEqual(answered.code, 200, `the route answers 200; it answered ${JSON.stringify(answered)}`);
    assert.strictEqual(campaign.settings.subject, 'After', 'the subject is edited');
    assert.strictEqual(campaign.settings.all, true, 'and the campaign still goes to the whole list');
  });

  test('an edit that sends all as false stops a campaign sending to the whole list', async () => {
    const own = await ownFirestore({ docs: {
      'marketing-campaigns/_test-put-all-off': { status: 'pending', sendAt: 4070919600, type: 'email', settings: { name: '[TEST] To all', subject: 'Before', all: true } },
    } });
    const omega = ownOmega({ admin: own.admin, config: { brand: { id: 'acme', name: 'Acme' } } });

    const answered = await requestCampaign(omega, { id: '_test-put-all-off', all: false }, 'PUT');
    const [campaign] = await campaignsOf(own);

    assert.strictEqual(answered.code, 200, `the route answers 200; it answered ${JSON.stringify(answered)}`);
    assert.strictEqual(campaign.settings.all, false, 'the campaign no longer goes to the whole list');
    assert.strictEqual(campaign.settings.subject, 'Before', 'and nothing it did not name changed');
  });
});
