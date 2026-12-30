/**
 * Where a test campaign goes: to the one address the brand's config names, or to one made-up
 * address on a testing run, whatever audience it asked for. SendGrid gets the address as a
 * contact first, then a short-lived group of it alone, so no group of the account is read.
 * Beehiiv has a lasting group for it, with the address in its name.
 *
 * Plain-node: the real Marketing library against the fake provider API in
 * _campaign-harness.js, so what is asserted is what each provider was sent.
 */
const assert = require('node:assert/strict');
const { describe, test, applyEnv } = require('@omega.js/backend/test');
const { BRAND, brandConfig, rowSenders, fakeProviderApi, PROVIDER_KEYS, campaign, attempt, failures, expectFailureNames } = require('../../lib/_campaign-harness.js');

applyEnv(PROVIDER_KEYS);

const EXTENDED = { TEST_EXTENDED_MODE: '1' };

/** The question of a group that holds one address alone, `address` as the query spells it. */
const asksFor = (address) => `SELECT contact_id, updated_at FROM contact_data WHERE email = '${address}'`;

/** The questions of the groups a send made at SendGrid, in order. */
const questions = (api) => api.tempSegments().map(({ body }) => body.query_dsl);

/** The ids of the groups SendGrid was asked to delete, in order. */
const deletedGroups = (api) => api.calls.filter(({ method, url }) => method === 'DELETE' && url.includes('/marketing/segments/2.0/')).map(({ url }) => url.split('/').at(-1));

const FREE = { subscription_free: { id: 'sg_free', query: 'SELECT contact_id, updated_at FROM contact_data WHERE "subscription_status" = \'active\'' } };

// What an older omega left in the account: a test group that asks for somebody else's address
const OLD_GROUP = { test_admin: { id: 'sg_old', query: asksFor('stranger@other-company.test') } };

/** A test campaign for the free users, `extra` over it. */
const testCampaign = (extra) => campaign({ providers: ['campaigns'], segments: ['subscription_free'], test: true, ...extra });

describe('A test campaign through SendGrid', () => {
  test('it goes to one short-lived group of the brand\'s, which asks for the brand\'s own address alone', async () => {
    const api = fakeProviderApi({ sendgridSegments: FREE });
    const outcome = await attempt(api, testCampaign());

    assert.deepStrictEqual(questions(api), [asksFor('support@acme.test')], JSON.stringify(outcome));

    const [{ body: { name }, response: { id } }] = api.tempSegments();
    assert.match(name, /^__temp_acme_\d+$/);
    assert.deepStrictEqual(api.singleSends().map(({ body }) => body.send_to), [{ segment_ids: [id] }]);
    assert.deepStrictEqual(deletedGroups(api), [id], 'the group it made is gone again');
  });

  test('two brands on one account each reach their own address', async () => {
    const globex = { id: 'globex', name: 'Globex', url: 'https://globex.test', contact: { email: 'hello@globex.test' } };
    const api = fakeProviderApi({
      sendgridSegments: { ...FREE, test_admin: { id: 'sg_shared', query: asksFor('support@acme.test') } },
      verifiedSenders: [...rowSenders(), ...rowSenders(globex)],
    });

    for (const brand of [BRAND, globex]) {
      const { result } = await attempt(api, testCampaign(), { config: brandConfig(brand) });

      assert.strictEqual(result?.campaigns?.success, true, `${brand.id} sends, got ${JSON.stringify(result)}`);
    }

    assert.deepStrictEqual(questions(api), [asksFor('support@acme.test'), asksFor('hello@globex.test')]);
  });

  test('an old test_admin group in the account is not read, and its address is asked for by nobody', async () => {
    const api = fakeProviderApi({ sendgridSegments: { ...FREE, ...OLD_GROUP } });

    await attempt(api, testCampaign());

    assert.deepStrictEqual(api.calls.filter(({ url }) => url.includes('sg_old')), []);
    assert.deepStrictEqual(questions(api), [asksFor('support@acme.test')]);
  });

  test('SendGrid gets the address as a contact on no list, ahead of the group', async () => {
    const api = fakeProviderApi({ sendgridSegments: FREE });

    await attempt(api, testCampaign());

    assert.deepStrictEqual(api.contacts().map(({ body }) => body), [{ contacts: [{ email: 'support@acme.test' }] }]);

    const order = api.calls.filter((call) => [...api.contacts(), ...api.tempSegments()].includes(call)).map(({ method }) => method);
    assert.deepStrictEqual(order, ['PUT', 'POST'], 'the contact, then the group');
  });

  test('a contact SendGrid refuses fails its role in SendGrid\'s words, with no code, and the newsletter still goes out', async () => {
    const api = fakeProviderApi({
      sendgridSegments: FREE,
      beehiivSegments: { 'test_admin support@acme.test': 'bh_test' },
      contactRefusal: 'The contact limit is reached',
    });
    const { result } = await attempt(api, testCampaign({ providers: ['campaigns', 'newsletter'] }));

    assert.strictEqual(result?.campaigns?.success, false, JSON.stringify(result));
    assert.match(result.campaigns.error, /^SendGrid did not take the test address as a contact: .*The contact limit is reached/);
    assert.strictEqual(result.campaigns.code, undefined, 'a refusal is not a permanent fault');
    assert.deepStrictEqual([...api.tempSegments(), ...api.singleSends()], [], 'no group and no campaign is made');
    assert.strictEqual(result.newsletter?.success, true, JSON.stringify(result));
    assert.strictEqual(api.beehiivPosts().length, 1);
  });

  test('the address is handed over in small letters, and a quote in it cannot end the question', async () => {
    for (const [written, contact, asked] of [
      ['Support@Acme.test', 'support@acme.test', 'support@acme.test'],
      ['o\'brien@acme.test', 'o\'brien@acme.test', 'o\'\'brien@acme.test'],
    ]) {
      const api = fakeProviderApi({ sendgridSegments: FREE });

      await attempt(api, testCampaign(), { config: brandConfig({ contact: { email: written } }) });

      assert.deepStrictEqual(questions(api), [asksFor(asked)], written);
      assert.deepStrictEqual(api.contacts().flatMap(({ body }) => body.contacts.map(({ email }) => email)), [contact], written);
    }
  });

  test('a campaign that names test_admin as its group, and is no test, reaches nobody', async () => {
    for (const sendgridSegments of [FREE, { ...FREE, ...OLD_GROUP }]) {
      for (const config of [brandConfig(), brandConfig({ contact: {} })]) {
        const api = fakeProviderApi({ sendgridSegments });
        const outcome = await attempt(api, campaign({ providers: ['campaigns'], segments: ['test_admin'] }), { config });

        expectFailureNames(outcome, ['campaigns'], 'test_admin');
        assert.deepStrictEqual([...api.tempSegments(), ...api.singleSends()], []);
      }
    }
  });
});

test('a test campaign of a brand with no contact address is refused with the key to set, and neither service is asked for anything', async () => {
  const api = fakeProviderApi({ sendgridSegments: { ...FREE, ...OLD_GROUP }, beehiivSegments: { test_admin: 'bh_old' } });
  const outcome = await attempt(api, testCampaign({ providers: ['campaigns', 'newsletter'] }), { config: brandConfig({ contact: {} }) });
  const refused = failures(outcome, null);

  assert.ok(refused.some(({ error, code }) => code === 400 && error === 'Missing brand.contact.email in config/omega.json5'), JSON.stringify(refused));
  assert.deepStrictEqual(api.calls, []);
});

describe('A campaign on a testing run', () => {
  for (const [lane, env] of [['a plain', { TEST_EXTENDED_MODE: undefined }], ['an extended', EXTENDED]]) {
    test(`${lane} one goes to the made-up address alone, whatever audience was asked for, and SendGrid gets no contact`, async () => {
      for (const asked of [{ segments: ['subscription_free'] }, { lists: ['lst_other'] }, { all: true }]) {
        const api = fakeProviderApi({ sendgridSegments: { ...FREE, ...OLD_GROUP } });
        const outcome = await attempt(api, campaign({ name: 'Summer Sale', providers: ['campaigns'], ...asked }), { env });

        assert.deepStrictEqual(questions(api), [asksFor('_test-campaign@example.com')], `${JSON.stringify(asked)} answered ${JSON.stringify(outcome)}`);
        assert.deepStrictEqual(api.contacts(), []);
        assert.strictEqual(api.singleSends().length, 1, JSON.stringify(outcome));

        const { name, send_to: sendTo } = api.singleSends()[0].body;
        assert.deepStrictEqual(sendTo, { segment_ids: [api.tempSegments()[0].response.id] });
        assert.ok(name.startsWith('[TEST]'), `the campaign says it is a test, got ${name}`);
      }
    });
  }

  // SendGrid needs no address of the brand's there, but the test group at Beehiiv is named by it
  test('one through both services, of a brand with no contact address, fails with the key to set and is sent nowhere', async () => {
    const api = fakeProviderApi({ sendgridSegments: { ...FREE, ...OLD_GROUP }, beehiivSegments: { subscription_free: 'bh_free' } });
    const outcome = await attempt(api, campaign({ providers: ['campaigns', 'newsletter'], segments: ['subscription_free'] }), { config: brandConfig({ contact: {} }), env: EXTENDED });
    const refused = failures(outcome, null);

    assert.ok(refused.some(({ error, code }) => code === 400 && error.includes('brand.contact.email')), JSON.stringify(refused));
    assert.deepStrictEqual([...api.singleSends(), ...api.beehiivPosts()], []);
    assert.deepStrictEqual(deletedGroups(api), api.tempSegments().map(({ response }) => response.id), 'each group it made is gone again');
  });
});

describe('A test campaign through Beehiiv', () => {
  const toReaders = testCampaign({ providers: ['newsletter'] });

  // The whole `recipients`, so the post carries no tier and no copy on the web
  test('its post goes to the group with the brand\'s address in its name, as a draft on a testing run', async () => {
    for (const [env, status] of [[undefined, 'confirmed'], [EXTENDED, 'draft']]) {
      const api = fakeProviderApi({ beehiivSegments: { subscription_free: 'bh_free', test_admin: 'bh_old', 'test_admin support@acme.test': 'bh_test' } });
      const outcome = await attempt(api, toReaders, { env });

      assert.deepStrictEqual(
        api.beehiivPosts().map(({ body }) => ({ status: body.status, recipients: body.recipients })),
        [{ status, recipients: { email: { include_segment_ids: ['bh_test'] } } }],
        JSON.stringify(outcome),
      );
    }
  });

  test('a publication that has only an old test_admin gets no post, and the failure names the group', async () => {
    const api = fakeProviderApi({ beehiivSegments: { subscription_free: 'bh_free', test_admin: 'bh_old' } });
    const outcome = await attempt(api, toReaders);

    expectFailureNames(outcome, ['newsletter'], 'test_admin');
    assert.deepStrictEqual(api.beehiivPosts(), []);
  });
});
