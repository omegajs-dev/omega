/**
 * A campaign reaches whom it names, and one whose audience resolves to nothing never sends.
 *
 * A segment key with no segment behind it, or a segment with no query, must
 * fail the campaign with a coded error naming the key, and neither provider
 * may be handed a send: an empty or unscoped audience is a send to the wrong
 * people. A query written across lines must reach the brand-scoped segment
 * whole, or the audience widens to its first line.
 *
 * Plain-node: the real Marketing library against the fake provider API in
 * _campaign-harness.js, so what is asserted is what each provider was sent.
 */
const assert = require('node:assert/strict');
const { describe, test, applyEnv } = require('@omega.js/backend/test');
const { brandConfig, fakeProviderApi, PROVIDER_KEYS, withProviderApi, campaignCtx } = require('../../lib/_campaign-harness.js');
const { tempSegmentPrefix } = require('../../../dist/omega/libraries/email/constants.js');

applyEnv(PROVIDER_KEYS);

// The account's segments as SendGrid lists them, each with a one-line query.
const SENDGRID_SEGMENTS = {
  subscription_free: { id: 'sg_free', query: 'SELECT c.contact_id, c.updated_at FROM contact_data as c WHERE "subscription_status" = \'active\'' },
  engagement_inactive_5m: { id: 'sg_inactive_5m', query: 'SELECT c.contact_id, c.updated_at FROM contact_data as c WHERE "engagement_last" <= timestampadd(day, -150, CURRENT_TIMESTAMP)' },
};

const BEEHIIV_SEGMENTS = { subscription_free: 'bh_free' };

function campaign(extra) {
  return {
    name: '[TEST] Audience',
    subject: 'Audience',
    template: 'card',
    data: { content: { title: 'Audience', message: 'A body for the audience.' } },
    sendAt: 'now',
    ...extra,
  };
}

/** Send once, on a run whose sends go out unless `env` says another; answer the throw, or the per-role result. */
async function attempt(api, settings, { config = brandConfig(), env } = {}) {
  return withProviderApi(api, async () => {
    const { ctx } = campaignCtx({ config, env });

    try {
      return { result: await ctx.email.sendCampaign(settings) };
    } catch (error) {
      return { thrown: error };
    }
  });
}

/**
 * The campaign failed: a throw, or every requested role (every answered one
 * when `roles` is null) answered a failure. Answers the failures to read.
 */
function failures({ thrown, result }, roles) {
  if (thrown) {
    return [{ error: thrown.message, code: thrown.code }];
  }

  const answered = (roles || Object.keys(result || {})).map((role) => result?.[role]);

  assert.ok(answered.length > 0 && answered.every((entry) => entry && entry.success === false), `every requested role must fail, got ${JSON.stringify(result)}`);

  return answered;
}

function expectFailureNames(outcome, roles, key) {
  for (const failure of failures(outcome, roles)) {
    assert.ok(String(failure.error).includes(key), `the failure names the key ${key}`);
    assert.strictEqual(failure.code, 400, `a permanent fault is a coded 400, got ${failure.code}`);
  }
}

describe('A campaign audience that resolves to nothing fails before anything is sent', () => {
  test('no segments, no lists and no brand list is no audience: nothing is sent, as a coded 400', async () => {
    const config = brandConfig();
    delete config.marketing.campaigns.providers.sendgrid.listId;

    const api = fakeProviderApi({ sendgridSegments: SENDGRID_SEGMENTS });
    const outcome = await attempt(api, campaign({ providers: ['campaigns'] }), { config });

    assert.deepStrictEqual(api.singleSends().map((call) => call.body.send_to), [], 'a send with no audience at all never reaches SendGrid');
    failures(outcome, ['campaigns']).forEach((failure) => assert.strictEqual(failure.code, 400, `no audience is a permanent fault, got ${JSON.stringify(failure)}`));
  });

  test('a listing outage with no code fails its own role, and the other role still sends', async () => {
    const api = fakeProviderApi({ sendgridSegments: SENDGRID_SEGMENTS, beehiivSegments: null });
    const { thrown, result } = await attempt(api, campaign({ providers: ['campaigns', 'newsletter'], segments: ['subscription_free'] }));

    assert.strictEqual(thrown, undefined, `a transient outage never throws the whole campaign, got ${thrown?.message}`);
    assert.strictEqual(api.singleSends().length, 1, `the campaigns role still sends, got ${JSON.stringify(result)}`);
    assert.strictEqual(result?.campaigns?.success, true, 'the campaigns role answers its send');
    assert.strictEqual(result?.newsletter?.success, false, `the newsletter role answers its own failure, got ${JSON.stringify(result?.newsletter)}`);
    assert.strictEqual(result?.newsletter?.code, undefined, 'an outage is not a permanent fault');
    assert.strictEqual(api.beehiivPosts().length, 0, 'the failed role posts nothing');
  });

  test('a campaign naming no segments lists no segments on either provider', async () => {
    const api = fakeProviderApi({ sendgridSegments: SENDGRID_SEGMENTS, beehiivSegments: BEEHIIV_SEGMENTS });

    await attempt(api, campaign({ providers: ['campaigns', 'newsletter'] }));

    assert.deepStrictEqual(api.segmentListings().map((call) => call.url), [], 'no segment key, so no segment listing');
  });

  test('a coded 400 on one role\'s audience holds the other role\'s send', async () => {
    // SendGrid has this segment; the publication does not, a permanent fault
    const api = fakeProviderApi({ sendgridSegments: SENDGRID_SEGMENTS, beehiivSegments: BEEHIIV_SEGMENTS });
    const { thrown, result } = await attempt(api, campaign({ providers: ['campaigns', 'newsletter'], segments: ['engagement_inactive_5m'] }));
    const failed = thrown ? [{ error: thrown.message, code: thrown.code }] : Object.values(result || {}).filter((entry) => entry?.success === false);

    assert.deepStrictEqual(api.beehiivPosts().map((call) => call.body.recipients), [], 'the faulted role sends nothing');
    assert.deepStrictEqual(api.singleSends().map((call) => call.body.send_to), [], 'the healthy role is held too, so the campaign never half-sends');
    assert.ok(failed.some((failure) => String(failure.error).includes('engagement_inactive_5m') && failure.code === 400), `the fault names the key as a coded 400, got ${JSON.stringify(thrown?.message || result)}`);
  });

  test('a campaign that names no list, for a group Beehiiv does not have, goes to that group through SendGrid alone', async () => {
    const api = fakeProviderApi({ sendgridSegments: SENDGRID_SEGMENTS, beehiivSegments: BEEHIIV_SEGMENTS });
    const { thrown, result } = await attempt(api, campaign({ segments: ['engagement_inactive_5m'] }));

    assert.strictEqual(thrown, undefined);
    assert.deepStrictEqual(Object.keys(result), ['campaigns']);
    assert.strictEqual(result.campaigns.success, true, JSON.stringify(result));
    assert.deepStrictEqual({ singleSends: api.singleSends().length, posts: api.beehiivPosts().length }, { singleSends: 1, posts: 0 });
  });

  test('a providers word that is no role sends nothing on any role and the failure names it', async () => {
    const api = fakeProviderApi({ sendgridSegments: SENDGRID_SEGMENTS, beehiivSegments: BEEHIIV_SEGMENTS });
    const outcome = await attempt(api, campaign({ providers: ['sendgrid'], segments: ['subscription_free'] }));

    assert.deepStrictEqual(api.singleSends().map((call) => call.body.send_to), [], 'no Single Send goes out for a provider id in place of a role');
    assert.deepStrictEqual(api.beehiivPosts().map((call) => call.body.recipients), [], 'no Beehiiv post goes out for a provider id in place of a role');
    expectFailureNames(outcome, null, 'sendgrid');
  });

  test('an unknown segment key sends nothing and the failure names it', async () => {
    const api = fakeProviderApi({ sendgridSegments: SENDGRID_SEGMENTS, beehiivSegments: BEEHIIV_SEGMENTS });
    const roles = ['campaigns', 'newsletter'];
    const outcome = await attempt(api, campaign({ providers: roles, segments: ['subscription_freee'] }));

    assert.deepStrictEqual(api.singleSends().map((call) => call.body.send_to), [], 'no Single Send is created for an unknown key');
    assert.deepStrictEqual(api.beehiivPosts().map((call) => call.body.recipients), [], 'no Beehiiv post is created for an unknown key');
    expectFailureNames(outcome, roles, 'subscription_freee');
  });

  test('a requested segment with no query sends nothing and the failure names it', async () => {
    const api = fakeProviderApi({
      sendgridSegments: { ...SENDGRID_SEGMENTS, subscription_paid: { id: 'sg_paid', query: null } },
    });
    const outcome = await attempt(api, campaign({ providers: ['campaigns'], segments: ['subscription_paid'] }));

    assert.deepStrictEqual(api.singleSends().map((call) => call.body.send_to), [], 'a segment with no query is no audience, so no Single Send');
    expectFailureNames(outcome, ['campaigns'], 'subscription_paid');
  });

  test('a segment query written across lines reaches the brand-scoped segment whole', async () => {
    const api = fakeProviderApi({
      sendgridSegments: {
        subscription_paid: {
          id: 'sg_paid',
          query: [
            'SELECT c.contact_id, c.updated_at FROM contact_data as c',
            'WHERE "subscription_status" = \'active\'',
            '  AND "subscription_plan" != \'basic\'',
          ].join('\n'),
        },
      },
    });

    await attempt(api, campaign({ providers: ['campaigns'], segments: ['subscription_paid'] }));

    const scoped = api.tempSegments().map((call) => call.body.query_dsl);

    assert.strictEqual(scoped.length, 1, `one brand-scoped segment is created, got ${JSON.stringify(scoped)}`);
    assert.ok(scoped[0].includes('"subscription_status" = \'active\''), 'the first line\'s condition is kept');
    assert.ok(scoped[0].includes('"subscription_plan" != \'basic\''), 'the condition on the next line is kept, so the audience is not widened');
    assert.ok(scoped[0].includes('"brand_id" = \'acme\''), 'the audience is still scoped to the brand');
  });

  // The manager's sweep deletes a leftover temp segment only under this brand's prefix
  test('the brand-scoped segment is named with this brand\'s temp prefix and a number', async () => {
    const api = fakeProviderApi({ sendgridSegments: SENDGRID_SEGMENTS });

    await attempt(api, campaign({ providers: ['campaigns'], segments: ['subscription_free'] }));

    const names = api.tempSegments().map((call) => call.body.name);
    const prefix = tempSegmentPrefix(brandConfig().brand.id);
    assert.strictEqual(names.length, 1, `one brand-scoped segment is created, got ${JSON.stringify(names)}`);
    assert.ok(names[0].startsWith(prefix), `${names[0]} starts with ${prefix}`);
    assert.match(names[0].slice(prefix.length), /^\d+$/);
  });

  test('a key Beehiiv cannot resolve sends no post and the failure names it', async () => {
    // A real segment key that the publication has no segment for: Beehiiv
    // segments cannot be created by API, so this is a live shape.
    const api = fakeProviderApi({ sendgridSegments: SENDGRID_SEGMENTS, beehiivSegments: BEEHIIV_SEGMENTS });
    const outcome = await attempt(api, campaign({ providers: ['newsletter'], segments: ['engagement_inactive_5m'] }));

    assert.deepStrictEqual(api.beehiivPosts().map((call) => call.body.recipients), [], 'no post goes out to a raw, unresolved key');
    expectFailureNames(outcome, ['newsletter'], 'engagement_inactive_5m');
  });
});

describe('Who a campaign reaches on a testing run', () => {
  const FREE = '"subscription_status" = \'active\'';
  const TEST_ADMIN = '"email" = \'test.admin@acme.test\'';
  const segments = { ...SENDGRID_SEGMENTS, test_admin: { id: 'sg_test_admin', query: `SELECT c.contact_id, c.updated_at FROM contact_data as c WHERE ${TEST_ADMIN}` } };

  const ASKED = {
    segment: { segments: ['subscription_free'] },
    list: { lists: ['lst_other'] },
    everyone: { all: true },
  };

  /** Send one campaign to `asked` through SendGrid, and answer its name and who it goes to, each segment by its query. */
  async function reached(asked, env) {
    const api = fakeProviderApi({ sendgridSegments: segments, beehiivSegments: BEEHIIV_SEGMENTS });
    const outcome = await attempt(api, campaign({ name: 'Summer Sale', providers: ['campaigns'], ...asked }), { env });

    assert.strictEqual(api.singleSends().length, 1, `one campaign is created, the send answered ${JSON.stringify(outcome)}`);
    const { name, send_to: sendTo } = api.singleSends()[0].body;
    const queries = Object.fromEntries(api.tempSegments().map(({ response, body }) => [response.id, body.query_dsl]));

    return {
      name,
      audiences: [
        ...(sendTo.segment_ids || []).map((id) => queries[id]),
        ...(sendTo.list_ids || []),
        ...(sendTo.all ? ['everyone'] : []),
      ],
    };
  }

  for (const [lane, env] of [['a plain', { TEST_EXTENDED_MODE: undefined }], ['an extended', { TEST_EXTENDED_MODE: '1' }]]) {
    test(`${lane} testing run sends to the test address alone, whatever audience was asked for`, async () => {
      for (const asked of Object.values(ASKED)) {
        const { name, audiences } = await reached(asked, env);

        assert.strictEqual(audiences.length, 1, `one audience for ${JSON.stringify(asked)}, got ${JSON.stringify(audiences)}`);
        assert.ok(audiences[0].includes(TEST_ADMIN) && !audiences[0].includes(FREE), `the test address alone for ${JSON.stringify(asked)}, got ${audiences[0]}`);
        assert.ok(name.startsWith('[TEST]'), `the campaign says it is a test, got ${name}`);
      }
    });
  }

  test('a run that is no testing one sends to the audience it was asked for, through both services too', async () => {
    for (const asked of [ASKED.segment, { ...ASKED.segment, providers: ['campaigns', 'newsletter'] }]) {
      const segment = (await reached(asked)).audiences;

      assert.strictEqual(segment.length, 1, JSON.stringify(segment));
      assert.ok(segment[0].includes(FREE) && segment[0].includes('"brand_id" = \'acme\''), `the segment, scoped to the brand, got ${segment[0]}`);
    }

    assert.deepStrictEqual((await reached(ASKED.list)).audiences, ['lst_other']);
    assert.deepStrictEqual((await reached(ASKED.everyone)).audiences, ['everyone']);
  });
});

describe('Who a newsletter campaign reaches at Beehiiv', () => {
  const beehiivSegments = { subscription_free: 'bh_free', subscription_paid: 'bh_paid', test_admin: 'bh_test_admin' };

  /** Send one campaign to `asked` through the newsletter service, and answer the one post Beehiiv took. */
  async function posted(asked, env) {
    const api = fakeProviderApi({ beehiivSegments });
    const { thrown, result } = await attempt(api, campaign({ providers: ['newsletter'], ...asked }), { env });

    assert.strictEqual(result?.newsletter?.success, true, `Beehiiv takes the post, the send answered ${thrown?.message || JSON.stringify(result)}`);
    assert.strictEqual(api.beehiivPosts().length, 1);

    return api.beehiivPosts()[0].body;
  }

  // The whole `recipients`, so an email aimed at a group carries no tier and no copy on the web
  for (const [what, asked, recipients] of [
    ['a campaign for one group is an email to that group alone', { segments: ['subscription_free'] }, { email: { include_segment_ids: ['bh_free'] } }],
    ['a campaign for one group less another names both', { segments: ['subscription_free'], excludeSegments: ['subscription_paid'] }, { email: { include_segment_ids: ['bh_free'], exclude_segment_ids: ['bh_paid'] } }],
    ['a campaign that only leaves a group out goes to the free tier without it', { excludeSegments: ['subscription_paid'] }, { email: { tier_ids: ['free'], exclude_segment_ids: ['bh_paid'] } }],
    ['a campaign that names no group leaves its readers to Beehiiv', {}, undefined],
    ['a test send reaches the test group alone', { segments: ['subscription_free'], test: true }, { email: { include_segment_ids: ['bh_test_admin'] } }],
  ]) {
    test(what, async () => {
      assert.deepStrictEqual((await posted(asked)).recipients, recipients);
    });
  }

  test('on a testing run a campaign for one group is a draft for that group', async () => {
    const { status, recipients } = await posted({ segments: ['subscription_free'] }, { TEST_EXTENDED_MODE: '1' });

    assert.deepStrictEqual({ status, recipients }, { status: 'draft', recipients: { email: { include_segment_ids: ['bh_free'] } } });
  });
});
