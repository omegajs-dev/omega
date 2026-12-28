/**
 * Test: POST /marketing/campaign: Send a marketing campaign (Single Send)
 *
 * Over HTTP: creates campaign doc in Firestore, verifies structure
 * In-process: the real handler on an instance of the case's own, its Firestore the case's
 *   own on the emulator, for an immediate send the ten-minute job runs beside and one that fails
 */
const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, assertError, applyEnv } = require('@omega.js/backend/test');
const { loadHandler } = require('../../../dist/omega/libraries/load-handler.js');
const { validate } = require('../../../dist/omega/helpers/schema.js');
const { brandConfig, fakeProviderApi, PROVIDER_KEYS, withProviderApi, campaignCtx } = require('../../lib/_campaign-harness.js');
const { ownFirestore } = require('../../lib/_own-firestore.js');
const { ownOmega, ownContext } = require('../../lib/_own-omega.js');
const { recordLines, assertNoneHolds } = require('../../lib/_request-lines.js');
const { recordingResponse } = require('../../lib/_route-harness.js');

const ROUTES = Object.fromEntries(['get', 'post', 'put'].map((method) => [method.toUpperCase(), {
  route: loadHandler(require.resolve(`../../../dist/omega/routes/marketing/campaign/${method}.js`)),
  schema: loadHandler(require.resolve(`../../../dist/omega/schemas/marketing/campaign/${method}.js`)),
}]));
const cron = loadHandler(require.resolve('../../../dist/omega/events/cron/frequent/marketing-campaigns.js'));

applyEnv(PROVIDER_KEYS);

const ADMIN = { auth: { uid: '_test-campaign-route-admin', email: 'admin@acme.test' }, roles: { admin: true } };

/**
 * /marketing/campaign served in-process: the real schema resolves the input and the
 * real handler answers it, a refusal answered 400 and a throw with its own code, as the
 * pipeline answers them.
 * @param {object} omega - The instance
 * @param {object} input - The request body, or the query of a GET
 * @param {string} [method] - POST creates, PUT edits, GET lists
 * @returns {Promise<{code: number, body: *}>} What the route answered
 */
async function requestCampaign(omega, input, method = 'POST') {
  const { route, schema } = ROUTES[method];
  const res = recordingResponse();
  const { ctx } = ownContext(omega, { req: { method, headers: {}, query: {}, body: input }, res }, { user: ADMIN });
  const { data, error } = validate(schema(), input);

  if (error) {
    ctx.respond(error, { code: 400 });

    return res.sent;
  }

  await route({ ctx, omega, user: ctx.user, data, analytics: ctx.analytics }).catch((e) => ctx.respond(e, { code: e.code }));

  return res.sent;
}

/** Every campaign in a project of the case's own. */
async function campaignsOf(own) {
  return [...(await own.all())].filter(([docPath]) => docPath.startsWith('marketing-campaigns/')).map(([, data]) => data);
}

describe('Marketing campaign (POST create + send)', () => {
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

  test('an immediate campaign to a service that is off is answered and stored failed, each naming the line', async () => {
    const own = await ownFirestore();
    const api = fakeProviderApi();
    const config = brandConfig();
    const results = { campaigns: { success: false, error: 'the campaigns role is off (marketing.campaigns.enabled: false)' } };

    config.marketing.campaigns.enabled = false;

    const answered = await withProviderApi(api, () => requestCampaign(campaignCtx({ admin: own.admin, config }).ctx.omega, {
      name: '[TEST] Sent now to a service that is off',
      subject: 'Sent now',
      template: 'card',
      data: { content: { title: 'Hi', message: 'Hello' } },
      providers: ['campaigns'],
      sendAt: 'now',
    }));
    const [campaign] = await campaignsOf(own);

    assert.strictEqual(answered.code, 200, `the route answers its send; it answered ${JSON.stringify(answered)}`);
    assert.deepStrictEqual({ status: answered.body.status, results: answered.body.providers }, { status: 'failed', results });
    assert.deepStrictEqual({ status: campaign.status, results: campaign.results }, { status: 'failed', results });
    assert.deepStrictEqual(api.calls, [], 'no service is asked');
  });

  test('an immediate campaign both services refuse is answered and stored in their words, and its line hides the address they quote', async (t) => {
    const own = await ownFirestore();
    const quoted = 'sales@acme.test';
    const words = `The address ${quoted} is not verified.`;
    const results = { campaigns: { success: false, error: words }, newsletter: { success: false, error: words } };
    const api = fakeProviderApi();
    const answer = api.fetch;

    // Each takes every call but the campaign itself
    api.fetch = async (address, init = {}) => (String(init.method).toUpperCase() === 'POST' && /\/(?:singlesends|posts)$/.test(new URL(address).pathname)
      ? new Response(words, { status: 400 })
      : answer(address, init));

    const written = recordLines(t);
    const answered = await withProviderApi(api, () => requestCampaign(campaignCtx({ admin: own.admin }).ctx.omega, {
      name: '[TEST] Sent now and refused',
      subject: 'Sent now',
      template: 'card',
      data: { content: { title: 'Hi', message: 'Hello' } },
      providers: ['campaigns', 'newsletter'],
      sendAt: 'now',
    }));
    const { lines } = written();
    const [campaign] = await campaignsOf(own);

    assert.deepStrictEqual(answered.body.providers, results);
    assert.deepStrictEqual(campaign.results, results);
    assertNoneHolds(lines, [quoted]);
    assert.ok(lines.some((line) => line.includes('marketing/campaign sent:') && line.includes('The address *** is not verified.')), lines.join('\n'));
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

describe('Marketing campaign (GET lists them, the first due first)', () => {
  /** A campaign as the list reads it. */
  const campaign = (sendAt, { status = 'pending', type = 'email' } = {}) => ({ status, type, sendAt, settings: { name: '[TEST] Listed', subject: 'S' } });

  /**
   * One list of a backend that holds these campaigns, for each query a case asks.
   * @param {Object<string, object>} campaigns - Each campaign by its id
   * @returns {Promise<function(object): Promise<object>>} The list, answering `{ code }`, with the `ids` it holds, the one a query
   *   names by `id` alone, its `count` and its `nextCursor`, or `error`, what a refusal says
   */
  async function listOf(campaigns) {
    const own = await ownFirestore({ docs: Object.fromEntries(Object.entries(campaigns).map(([id, stored]) => [`marketing-campaigns/${id}`, stored])) });
    const omega = ownOmega({ admin: own.admin });

    return async (query) => {
      const { code, body } = await requestCampaign(omega, query, 'GET');

      return code === 200
        ? { code, ids: [body.campaigns || body.campaign].flat().map(({ id }) => id), count: body.count, nextCursor: body.nextCursor }
        : { code, error: `${body}` };
    };
  }

  test('a filter by status and one by type are each read to their end, two at a time, each campaign under its own id as it is alone', async () => {
    const list = await listOf({
      a: campaign(300),
      // Two due at one second, where the first page ends. Somebody wrote the id of another campaign on this one
      b: { id: 'a', ...campaign(200, { type: 'push' }) },
      c: campaign(200, { type: 'push' }),
      d: campaign(100, { status: 'sent', type: 'push' }),
      e: campaign(50, { status: 'sent' }),
      f: campaign(100),
    });

    assert.deepStrictEqual(await list({ status: 'pending', limit: '2' }), { code: 200, ids: ['f', 'b'], count: 2, nextCursor: 'b' });
    assert.deepStrictEqual(await list({ status: 'pending', limit: '3', startAfter: 'b' }), { code: 200, ids: ['c', 'a'], count: 2, nextCursor: null });

    assert.deepStrictEqual(await list({ type: 'push', limit: '2' }), { code: 200, ids: ['d', 'b'], count: 2, nextCursor: 'b' });
    assert.deepStrictEqual(await list({ type: 'push', limit: '2', startAfter: 'b' }), { code: 200, ids: ['c'], count: 1, nextCursor: null });

    assert.deepStrictEqual((await list({ id: 'b' })).ids, ['b']);
  });

  test('a cursor that names no campaign is a 400 that names it', async () => {
    const list = await listOf({ a: campaign(100) });
    const { code, error } = await list({ startAfter: 'gone' });

    assert.strictEqual(code, 400, error);
    assert.match(error, /^startAfter names no record: gone/);
  });

  test('a day, a time and a unix second name the same moment, as the start and as the end', async () => {
    const list = await listOf({ december: campaign(1798761599), 'new-year': campaign(1798761600), january: campaign(1799000000) });

    for (const moment of ['2027-01-01', '2027-01-01T00:00:00Z', '1798761600', 1798761600]) {
      assert.deepStrictEqual((await list({ start: moment })).ids, ['new-year', 'january'], `from ${moment}`);
      assert.deepStrictEqual((await list({ end: moment })).ids, ['december', 'new-year'], `to ${moment}`);
    }
  });

  test('now is this moment: from now on a campaign of tomorrow, and until now one of yesterday', async () => {
    const now = Math.floor(Date.now() / 1000);
    const DAY = 24 * 60 * 60;
    const list = await listOf({ yesterday: campaign(now - DAY), tomorrow: campaign(now + DAY) });

    assert.deepStrictEqual((await list({ start: 'now' })).ids, ['tomorrow']);
    assert.deepStrictEqual((await list({ end: 'now' })).ids, ['yesterday']);
  });

  test('a start or an end nobody can read is a 400 that names it, never a list of something else', async () => {
    const list = await listOf({ december: campaign(1798761599) });

    for (const field of ['start', 'end']) {
      const { code, error } = await list({ [field]: 'next tuesday' });

      assert.strictEqual(code, 400, `${field}: ${error}`);
      assert.match(error, /next tuesday/, field);
    }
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

/**
 * A pending campaign stored in a project of the case's own, and the edit that PUTs to it.
 * @param {string} id - The campaign id
 * @param {object} stored - The doc's own fields, over a pending email due in 2099
 * @returns {Promise<function(object): Promise<{answered: object, campaign: object}>>} The edit,
 *   answering what the route answered and the campaign as it is stored after
 */
async function storedCampaign(id, stored) {
  const own = await ownFirestore({ docs: {
    [`marketing-campaigns/${id}`]: { status: 'pending', sendAt: 4070919600, type: 'email', ...stored },
  } });
  const omega = ownOmega({ admin: own.admin, config: { brand: { id: 'acme', name: 'Acme' } } });

  return async (edit) => {
    const answered = await requestCampaign(omega, { id, ...edit }, 'PUT');
    const [campaign] = await campaignsOf(own);

    return { answered, campaign };
  };
}

describe('Marketing campaign (PUT clears what it sends empty)', () => {
  const ok = (answered) => assert.strictEqual(answered.code, 200, `the route answers 200; it answered ${JSON.stringify(answered)}`);

  test('lists, segments and a preheader sent empty are removed', async () => {
    const edit = await storedCampaign('_test-put-clear-targeting', { settings: {
      name: '[TEST] Clear', subject: 'S', lists: ['a'], segments: ['subscription_free'], preheader: 'Hi',
    } });
    const { answered, campaign } = await edit({ lists: [], segments: [], preheader: '' });

    ok(answered);
    assert.deepStrictEqual(campaign.settings, { name: '[TEST] Clear', subject: 'S' });
  });

  test('a recurrence sent as null is removed, as a one-off stores none', async () => {
    const edit = await storedCampaign('_test-put-clear-recurrence', {
      recurrence: { pattern: 'weekly', day: 3, hour: 9, minute: 0 },
      settings: { name: '[TEST] Recurring', subject: 'S' },
    });
    const { answered, campaign } = await edit({ recurrence: null });

    ok(answered);
    assert.strictEqual('recurrence' in campaign, false, 'the campaign is no longer recurring');
  });

  test('template data sent as null is removed', async () => {
    const edit = await storedCampaign('_test-put-clear-data', { settings: { name: '[TEST] Null data', subject: 'S', data: { content: { title: 'T' } } } });
    const { answered, campaign } = await edit({ data: null });

    ok(answered);
    assert.strictEqual('data' in campaign.settings, false, 'no template data is stored');
  });

  test('a recurrence is replaced whole, never keeping a stale nth', async () => {
    const edit = await storedCampaign('_test-put-replace-recurrence', {
      recurrence: { pattern: 'monthly-weekday', day: 3, nth: 2, hour: 17, minute: 30 },
      settings: { name: '[TEST] Recurring', subject: 'S' },
    });
    const { answered, campaign } = await edit({ recurrence: { pattern: 'weekly', day: 3, hour: 9, minute: 0 } });

    ok(answered);
    assert.deepStrictEqual(campaign.recurrence, { pattern: 'weekly', day: 3, hour: 9, minute: 0 });
  });

  test('an object is entered key by key: a key it names empty is removed, one it does not name is kept', async () => {
    const edit = await storedCampaign('_test-put-content-keys', { settings: {
      name: '[TEST] Content', subject: 'S', data: { content: { title: 'T', message: 'M', discountCode: 'D' } },
      utm: { utm_source: 'x', utm_term: 'y' },
    } });
    const { answered, campaign } = await edit({
      data: { content: { message: 'New', discountCode: '' } },
      utm: { utm_source: '', utm_term: 'z' },
    });

    ok(answered);
    assert.deepStrictEqual(campaign.settings.data.content, { title: 'T', message: 'New' });
    assert.deepStrictEqual(campaign.settings.utm, { utm_term: 'z' });
  });

  test('providers sent as an empty list are removed, so the campaign names no list', async () => {
    const edit = await storedCampaign('_test-put-clear-providers', { settings: { name: '[TEST] Roles', subject: 'S', providers: ['campaigns'] } });
    const { answered, campaign } = await edit({ providers: [] });

    ok(answered);
    assert.strictEqual('providers' in campaign.settings, false, 'no providers key is stored');
  });

  test('a field every campaign has cannot be cleared: 400 naming it, and nothing is written', async () => {
    const stored = { status: 'pending', sendAt: 4070919600, type: 'email', settings: { name: '[TEST] Required', subject: 'Before' } };
    const edit = await storedCampaign('_test-put-required', stored);

    // The type is refused by its schema's enum, before the route runs
    const why = { type: '\\{type\\}: must be one of \\[email, push\\]' };

    for (const field of ['name', 'subject', 'type', 'sendAt']) {
      const { answered, campaign } = await edit({ [field]: '', preheader: 'Never written' });

      assert.strictEqual(answered.code, 400, `${field} sent empty is refused; it answered ${JSON.stringify(answered)}`);
      assert.match(JSON.stringify(answered.body), new RegExp(why[field] || `${field}\\W+cannot be cleared`), 'naming the field');
      assert.deepStrictEqual(campaign, stored, `and nothing is written for ${field}`);
    }
  });

  test('a drag reschedule naming only the send time keeps every other field', async () => {
    const settings = { name: '[TEST] Drag', subject: 'Before', all: true, segments: ['subscription_free'], utm: { utm_term: 'y' } };
    const edit = await storedCampaign('_test-put-drag', { type: 'push', settings });
    const { answered, campaign } = await edit({ sendAt: 4102444800 });

    ok(answered);
    assert.strictEqual(campaign.sendAt, 4102444800, 'the campaign is moved');
    assert.strictEqual(campaign.type, 'push', 'and keeps its type');
    assert.deepStrictEqual(campaign.settings, settings, 'and every setting');
  });

  test('push fields are editable: an icon sent empty is removed and filters are entered key by key', async () => {
    const edit = await storedCampaign('_test-put-push', { type: 'push', settings: {
      name: '[TEST] Push', subject: 'S', icon: 'https://acme.test/icon.png', clickAction: 'https://acme.test', filters: { owner: 'someone' },
    } });
    const { answered, campaign } = await edit({ icon: '', filters: { tags: ['beta'], owner: '' } });

    ok(answered);
    assert.strictEqual('icon' in campaign.settings, false, 'the icon is removed');
    assert.strictEqual(campaign.settings.clickAction, 'https://acme.test', 'the click target it did not name is kept');
    assert.deepStrictEqual(campaign.settings.filters, { tags: ['beta'] });
  });

  test('the test box is editable: on stamps the editing admin, off removes the stamp', async () => {
    const edit = await storedCampaign('_test-put-test-box', { settings: { name: '[TEST] Test box', subject: 'S' } });

    const on = await edit({ test: true });
    ok(on.answered);
    assert.strictEqual(on.campaign.settings.test, true, 'test mode is on');
    assert.strictEqual(on.campaign.settings._testUid, ADMIN.auth.uid, 'for the admin who saved it');

    const off = await edit({ test: false });
    ok(off.answered);
    assert.strictEqual(off.campaign.settings.test, false, 'test mode is off');
    assert.strictEqual('_testUid' in off.campaign.settings, false, 'and the stamp is gone');
  });

  test('a key holding a dot is written as one key, never split into a path', async () => {
    const edit = await storedCampaign('_test-put-dotted-key', { settings: { name: '[TEST] Dot', subject: 'S', data: { 'a.b': 'old', kept: 1 } } });
    const { answered, campaign } = await edit({ data: { 'a.b': 'new' } });

    ok(answered);
    assert.deepStrictEqual(campaign.settings.data, { 'a.b': 'new', kept: 1 });
  });

  test('a create stores only set values, at every depth', async () => {
    const own = await ownFirestore();
    const omega = ownOmega({ admin: own.admin, config: { brand: { id: 'acme', name: 'Acme' } } });

    const answered = await requestCampaign(omega, {
      name: '[TEST] Create with blanks',
      subject: 'S',
      sendAt: 4070919600,
      lists: [],
      preheader: '',
      utm: { utm_source: '', utm_medium: '', utm_campaign: '', utm_term: '', utm_content: '' },
      data: { content: { message: 'M', discountCode: '' } },
    });
    const [campaign] = await campaignsOf(own);

    ok(answered);
    for (const key of ['lists', 'preheader', 'utm']) {
      assert.strictEqual(key in campaign.settings, false, `no ${key} key is stored`);
    }
    assert.deepStrictEqual(campaign.settings.data.content, { message: 'M' });
  });

  test('a create is stamped created and updated at one whole second', async () => {
    const own = await ownFirestore();
    const omega = ownOmega({ admin: own.admin, config: { brand: { id: 'acme', name: 'Acme' } } });

    ok(await requestCampaign(omega, { name: '[TEST] Stamped', subject: 'S', sendAt: 4070919600 }));
    const [{ metadata }] = await campaignsOf(own);

    assert.deepStrictEqual(metadata.updated, metadata.created, 'a new campaign is updated when it is created');
    assert.strictEqual(metadata.created.timestamp, new Date(metadata.created.timestampUNIX * 1000).toISOString(), 'both halves name one whole second');
  });

  test('a push create stores its icon and click action', async () => {
    const own = await ownFirestore();
    const omega = ownOmega({ admin: own.admin, config: { brand: { id: 'acme', name: 'Acme' } } });

    const answered = await requestCampaign(omega, {
      type: 'push',
      name: '[TEST] Push create',
      subject: 'S',
      sendAt: 4070919600,
      icon: 'https://acme.test/icon.png',
      clickAction: 'https://acme.test/sale',
    });
    const [campaign] = await campaignsOf(own);

    ok(answered);
    assert.strictEqual(campaign.settings.icon, 'https://acme.test/icon.png');
    assert.strictEqual(campaign.settings.clickAction, 'https://acme.test/sale');
  });
});

describe('Marketing campaign (a request the schema refuses writes nothing)', () => {
  const refused = (answered, message) => {
    assert.strictEqual(answered.code, 400, `the request is refused; it answered ${JSON.stringify(answered)}`);
    assert.match(JSON.stringify(answered.body), new RegExp(message.replace(/[[\]{}]/g, '\\$&')), 'naming why');
  };

  test('an edit whose data holds an empty key is refused and the stored doc is unchanged', async () => {
    const stored = { status: 'pending', sendAt: 4070919600, type: 'email', settings: { name: '[TEST] Empty key', subject: 'S', data: { content: { title: 'T' } } } };
    const edit = await storedCampaign('_test-put-empty-key', stored);
    const { answered, campaign } = await edit({ data: { content: { '': 'x' } } });

    refused(answered, 'Invalid settings {data.content}: holds an empty key');
    assert.deepStrictEqual(campaign, stored);
  });

  test('a create whose utm holds an empty key is refused and no campaign is written', async () => {
    const own = await ownFirestore();
    const omega = ownOmega({ admin: own.admin, config: { brand: { id: 'acme', name: 'Acme' } } });

    const answered = await requestCampaign(omega, { name: '[TEST] Empty key', subject: 'S', sendAt: 4070919600, utm: { '': 'x' } });

    refused(answered, 'Invalid settings {utm}: holds an empty key');
    assert.deepStrictEqual(await campaignsOf(own), []);
  });

  test('a create of an unknown type is refused and no campaign is written', async () => {
    const own = await ownFirestore();
    const omega = ownOmega({ admin: own.admin, config: { brand: { id: 'acme', name: 'Acme' } } });

    const answered = await requestCampaign(omega, { type: 'sms', name: '[TEST] Unknown type', subject: 'S', sendAt: 4070919600 });

    refused(answered, 'Invalid settings {type}: must be one of [email, push]');
    assert.deepStrictEqual(await campaignsOf(own), []);
  });

  test('an edit sending all as a string is refused and the campaign keeps its audience', async () => {
    const stored = { status: 'pending', sendAt: 4070919600, type: 'email', settings: { name: '[TEST] Wrong type', subject: 'S', all: false } };
    const edit = await storedCampaign('_test-put-all-string', stored);
    const { answered, campaign } = await edit({ all: 'no' });

    refused(answered, 'Invalid settings {all}: must be a boolean');
    assert.deepStrictEqual(campaign, stored);
  });

  test('a create whose data is a string is refused and no campaign is written', async () => {
    const own = await ownFirestore();
    const omega = ownOmega({ admin: own.admin, config: { brand: { id: 'acme', name: 'Acme' } } });

    const answered = await requestCampaign(omega, { name: '[TEST] Wrong type', subject: 'S', sendAt: 4070919600, data: 'x' });

    refused(answered, 'Invalid settings {data}: must be an object');
    assert.deepStrictEqual(await campaignsOf(own), []);
  });

  const BAD_RECURRENCES = [
    [{ pattern: 'fortnightly', hour: 9 }, 'recurrence.pattern'],
    [{ pattern: 'monthly-weekday', nth: 2, hour: 9 }, 'recurrence.day'],
    [{ pattern: 'monthly-weekday', nth: 2, day: 15, hour: 9 }, 'recurrence.day'],
    [{ pattern: 'monthly-weekday', nth: 2, day: 3, hour: 24 }, 'recurrence.hour'],
  ];

  test('a create whose recurrence could not be scheduled is refused and no campaign is written', async () => {
    const own = await ownFirestore();
    const omega = ownOmega({ admin: own.admin, config: { brand: { id: 'acme', name: 'Acme' } } });

    for (const [recurrence, field] of BAD_RECURRENCES) {
      const answered = await requestCampaign(omega, { name: '[TEST] Bad recurrence', subject: 'S', sendAt: 4070919600, recurrence });

      refused(answered, field);
    }

    assert.deepStrictEqual(await campaignsOf(own), []);
  });

  test('an edit whose recurrence could not be scheduled is refused and the stored one is kept', async () => {
    const stored = { status: 'pending', sendAt: 4070919600, type: 'email', recurrence: { pattern: 'monthly-weekday', nth: 1, day: 0, hour: 9 }, settings: { name: '[TEST] Bad recurrence', subject: 'S' } };
    const edit = await storedCampaign('_test-put-bad-recurrence', stored);

    for (const [recurrence, field] of BAD_RECURRENCES) {
      const { answered, campaign } = await edit({ recurrence });

      refused(answered, field);
      assert.deepStrictEqual(campaign, stored);
    }
  });

  test('an edit sending a null send time is refused and the campaign stays where it was', async () => {
    const stored = { status: 'pending', sendAt: 4070919600, type: 'email', settings: { name: '[TEST] Null send time', subject: 'S' } };
    const edit = await storedCampaign('_test-put-null-send-at', stored);
    const { answered, campaign } = await edit({ sendAt: null });

    refused(answered, 'Invalid settings {sendAt}: must be one of the types [string, number]');
    assert.deepStrictEqual(campaign, stored);
  });

  test('an edit sending a null preheader is refused, and an empty one removes it', async () => {
    const stored = { status: 'pending', sendAt: 4070919600, type: 'email', settings: { name: '[TEST] Null preheader', subject: 'S', preheader: 'Hi' } };
    const edit = await storedCampaign('_test-put-null-preheader', stored);

    const nulled = await edit({ preheader: null });
    refused(nulled.answered, 'Invalid settings {preheader}: must be a string');
    assert.deepStrictEqual(nulled.campaign, stored);

    const emptied = await edit({ preheader: '' });
    assert.strictEqual(emptied.answered.code, 200, `the route answers 200; it answered ${JSON.stringify(emptied.answered)}`);
    assert.strictEqual('preheader' in emptied.campaign.settings, false, 'the preheader is removed');
  });
});
