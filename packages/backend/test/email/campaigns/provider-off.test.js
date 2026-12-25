/**
 * A due campaign whose every email service is off sends nothing and says which config line, or
 * which missing key, turned it off: a one-time one ends failed with that reason, a recurring one
 * waits for its next date and leaves no record. A newsletter goes the same road, and no issue is
 * written for it, but for a brand with the newsletter on and no key, whose issue is written for an
 * upload by hand.
 *
 * The real cron on a real instance, over a project of the case's own on the emulator and the
 * harness's fake of the clouds. The AI and the report's mail are its two stand-ins on the ctx.
 */
const assert = require('node:assert/strict');
const { describe, test, applyEnv } = require('@omega.js/backend/test');
const { recurringCampaigns } = require('../../../dist/omega/libraries/email/recurring-campaigns.js');
const { brandConfig, fakeProviderApi, PROVIDER_KEYS, SENDING, withCampaignCron, recurringNewsletter, NEWSLETTER_FIXTURE } = require('../../lib/_campaign-harness.js');
const { ownFirestore } = require('../../lib/_own-firestore.js');

applyEnv(PROVIDER_KEYS);

const CAMPAIGN_ID = '_test-provider-off';
const NO_KEY = { ...SENDING, BEEHIIV_API_KEY: undefined };

// The email sections of a brand that turned a service off, and the words for it
const CAMPAIGNS_OFF = { campaigns: { enabled: false } };
const BEEHIIV_OFF = { newsletter: { providers: { beehiiv: false } } };
const NEVER_ON = { newsletter: { enabled: undefined } };
const CAMPAIGNS_WORDS = 'the campaigns role is off (marketing.campaigns.enabled: false)';
const BEEHIIV_WORDS = 'the newsletter role is off (marketing.newsletter.providers.beehiiv: false)';
const NEVER_ON_WORDS = 'the newsletter role is off (marketing.newsletter.enabled is not true)';

const { settings: NEWSLETTER_SETTINGS, recurrence: WEEKLY } = recurringNewsletter().doc;
const NEWSLETTER = { type: 'email', generator: 'newsletter', settings: NEWSLETTER_SETTINGS };

/** A plain email campaign through these services, or one that names none. */
function email(providers) {
  return {
    type: 'email',
    settings: { name: '[TEST] Provider off', subject: 'Provider off', template: 'card', data: { content: { title: 'Hi', message: 'Hello' } }, ...(providers ? { providers } : {}) },
  };
}

/**
 * One cron pass over one campaign due ten minutes ago.
 * @param {object} campaign - Its type, settings and the like
 * @param {object} [options]
 * @param {object} [options.sections] - Laid over the brand's own email sections; an undefined key is one it never wrote
 * @param {object} [options.env] - The instance's own env (default: a run whose sends go out)
 * @param {string} [options.id] - The campaign's id
 * @param {object} [options.docs] - More documents to start with, by path
 * @returns {Promise<object>} The campaign after it, the documents the pass changed or made, the history of the
 *   campaign, everything that was asked, the reports and the log
 */
async function runDue(campaign, { sections = {}, env, id = CAMPAIGN_ID, docs = {} } = {}) {
  const api = fakeProviderApi();
  const config = brandConfig();
  const campaignPath = `marketing-campaigns/${id}`;

  for (const [role, section] of Object.entries(sections)) Object.assign(config.marketing[role], section);

  const own = await ownFirestore({ docs: { ...docs, [campaignPath]: { status: 'pending', ...campaign, sendAt: Math.round(Date.now() / 1000) - 600 } } });
  const reports = [];
  const mail = async (settings) => { reports.push(settings); return { status: 'sent' }; };
  const logs = await withCampaignCron(api, { admin: own.admin, config, env, mail }, async (pass, written) => {
    await pass();
    return written;
  });

  return {
    campaign: await own.read(campaignPath),
    changed: await own.changed(),
    history: [...(await own.all()).values()].filter((doc) => [doc.generatedFrom, doc.recurringId].includes(id)),
    asked: [...api.aiCalls, ...[...api.calls, ...api.githubCalls()].map(({ method, url }) => `${method} ${url}`)],
    api,
    reports,
    logs,
  };
}

const logged = (logs) => `the cron logged: ${logs.join(' | ').slice(0, 2000)}`;

/** A recurring campaign waits for a future date, and the log says why this one was skipped. */
function assertSkipped({ campaign, history, logs }, words, id = CAMPAIGN_ID) {
  assert.strictEqual(campaign.status, 'pending', logged(logs));
  assert.ok(campaign.sendAt > Date.now() / 1000, `it waits for a future date, got ${campaign.sendAt}`);
  assert.deepStrictEqual(history, [], 'a date that was skipped did not fail, so it leaves no record');
  assert.ok(logs.some((line) => line.includes(`Campaign ${id}: ${words}, occurrence skipped, next occurrence: `)), logged(logs));
}

describe('A due campaign whose every email service is off', () => {
  for (const [what, { providers, sections, env, words }] of Object.entries({
    'marketing email turned off': { providers: ['campaigns'], sections: CAMPAIGNS_OFF, words: [CAMPAIGNS_WORDS] },
    'Beehiiv turned off': { providers: ['newsletter'], sections: BEEHIIV_OFF, words: [BEEHIIV_WORDS] },
    'a newsletter nobody turned on': { providers: ['newsletter'], sections: NEVER_ON, words: [NEVER_ON_WORDS] },
    'no SendGrid key': { providers: ['campaigns'], env: { ...SENDING, SENDGRID_API_KEY: undefined }, words: ['the campaigns role is off (no SENDGRID_API_KEY)'] },
    'both turned off and neither named': { sections: { ...CAMPAIGNS_OFF, ...BEEHIIV_OFF }, words: [CAMPAIGNS_WORDS, BEEHIIV_WORDS] },
  })) {
    test(`with ${what} a one-time one is failed, and its error and the log say why`, async () => {
      const { campaign, asked, logs } = await runDue(email(providers), { sections, env });

      assert.strictEqual(campaign.status, 'failed', logged(logs));
      assert.deepStrictEqual(String(campaign.error).split(' and ').sort(), [...words].sort());
      assert.ok(logs.some((line) => line.includes(campaign.error)), logged(logs));
      assert.deepStrictEqual(asked, [], 'nobody is asked for anything');
    });
  }

  test('a built-in sale waits for its next date, and nothing else is written', async () => {
    const { id, doc } = recurringCampaigns().find((campaign) => campaign.id === '_recurring-sale-free');
    const run = await runDue(doc, { sections: CAMPAIGNS_OFF, id });

    assertSkipped(run, CAMPAIGNS_WORDS, id);
    assert.deepStrictEqual(run.changed, [`marketing-campaigns/${id}`]);
    assert.deepStrictEqual(run.asked, [], 'nobody is asked for anything');
  });
});

describe('A due campaign for both email services with one of them off', () => {
  for (const [off, sections, on] of [
    ['Beehiiv', BEEHIIV_OFF, 'campaigns'],
    ['marketing email', CAMPAIGNS_OFF, 'newsletter'],
  ]) {
    test(`with ${off} off it is sent through the other alone`, async () => {
      const { campaign, api, logs } = await runDue(email(['campaigns', 'newsletter']), { sections });

      assert.strictEqual(campaign.status, 'sent', `${JSON.stringify(campaign.results)}; ${logged(logs)}`);
      assert.deepStrictEqual(Object.keys(campaign.results), [on]);
      assert.deepStrictEqual({ campaigns: api.singleSends().length, newsletter: api.beehiivPosts().length }, { campaigns: 0, newsletter: 0, [on]: 1 });
    });
  }
});

describe('A due newsletter on a brand whose newsletter is off', () => {
  for (const [what, sections, env, words] of [
    ['Beehiiv turned off', BEEHIIV_OFF, SENDING, BEEHIIV_WORDS],
    ['Beehiiv turned off and no key for it', BEEHIIV_OFF, NO_KEY, BEEHIIV_WORDS],
    ['no line that turns it on', NEVER_ON, SENDING, NEVER_ON_WORDS],
  ]) {
    test(`with ${what} a weekly one moves on to its next date, and no issue is written`, async () => {
      const run = await runDue({ ...NEWSLETTER, recurrence: WEEKLY }, { sections, env });

      assertSkipped(run, words);
      assert.deepStrictEqual(run.asked, [], 'nobody is asked for anything');
      assert.deepStrictEqual(run.reports, [], 'and no report is mailed');
    });
  }

  test('a one-time one is failed, its error naming the line', async () => {
    const { campaign, asked } = await runDue(NEWSLETTER, { sections: BEEHIIV_OFF });

    assert.strictEqual(campaign.status, 'failed');
    assert.strictEqual(campaign.error, BEEHIIV_WORDS);
    assert.deepStrictEqual(asked, [], 'nobody is asked for anything');
  });
});

describe('A due newsletter on a brand with the newsletter on and no Beehiiv key', () => {
  test('the issue is written and its report mailed, both the report and the history name the key, and the weekly campaign goes on', async () => {
    const { campaign, history, api, reports, logs } = await runDue({ ...NEWSLETTER, recurrence: WEEKLY }, { env: NO_KEY });

    assert.strictEqual(reports.length, 1, `one report is mailed; ${logged(logs)}`);
    assert.ok(JSON.stringify(reports[0]).includes(NEWSLETTER_FIXTURE.subject), 'it is of the issue the run wrote');
    assert.ok(JSON.stringify(reports[0]).includes('no BEEHIIV_API_KEY'), `it names the missing key: ${JSON.stringify(reports[0]).slice(0, 2000)}`);
    assert.deepStrictEqual(api.beehiivPosts(), [], 'nothing is posted');

    assert.deepStrictEqual(history.map(({ results }) => results), [{ newsletter: { success: false, error: 'the newsletter role is off (no BEEHIIV_API_KEY)' } }]);
    assert.strictEqual(campaign.status, 'pending');
    assert.ok(campaign.sendAt > Date.now() / 1000, `it waits for a future date, got ${campaign.sendAt}`);
  });
});

describe('What ends as it did, with every email service off', () => {
  const sections = { ...CAMPAIGNS_OFF, ...BEEHIIV_OFF };

  for (const [what, campaign, named] of [
    ['a campaign that names a word that is no service', email(['sendgrid']), /sendgrid/],
    ['one of an unknown type', { ...email(['campaigns']), type: 'sms' }, /sms/],
  ]) {
    test(`${what} is failed, its error naming that word`, async () => {
      const ended = await runDue(campaign, { sections });

      assert.strictEqual(ended.campaign.status, 'failed', logged(ended.logs));
      assert.match(String(ended.campaign.error), named);
      assert.deepStrictEqual(ended.asked, [], 'nobody is asked for anything');
    });
  }

  test('a push campaign is sent', async () => {
    const owner = '_test-provider-off-owner';
    const push = { type: 'push', settings: { name: '[TEST] Provider off', subject: 'Provider off', filters: { owner } } };
    // A push is sent by FCM, which a testing run captures
    const { campaign, logs } = await runDue(push, { sections, env: { TEST_EXTENDED_MODE: undefined }, docs: { [`notifications/${owner}`]: { token: owner, owner, tags: [] } } });

    assert.strictEqual(campaign.status, 'sent', logged(logs));
    assert.strictEqual(campaign.results.push.captured, 1);
  });
});
