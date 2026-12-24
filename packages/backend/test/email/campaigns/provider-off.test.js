/**
 * A brand that turned Beehiiv off has no newsletter: the frequent cron writes no issue for a due
 * campaign, asks nothing of the AI, the parent, GitHub or Beehiiv, and says which line turned it
 * off. A brand with the newsletter on and no key still gets its issue, for an upload by hand.
 *
 * The real cron on a real instance, over a project of the case's own on the emulator and the
 * harness's fake of the clouds. The AI and the report's mail are its two stand-ins on the ctx.
 */
const assert = require('node:assert/strict');
const { describe, test, applyEnv } = require('@omega.js/backend/test');
const { brandConfig, fakeProviderApi, PROVIDER_KEYS, SENDING, withCampaignCron, recurringNewsletter, NEWSLETTER_FIXTURE } = require('../../lib/_campaign-harness.js');
const { ownFirestore } = require('../../lib/_own-firestore.js');

applyEnv(PROVIDER_KEYS);

const CAMPAIGN_PATH = 'marketing-campaigns/_test-provider-off';
const OFF_LINE = 'marketing.newsletter.providers.beehiiv: false';
const NO_KEY = { ...SENDING, BEEHIIV_API_KEY: undefined };

/** The brand config with Beehiiv turned off. */
function beehiivOff() {
  const config = brandConfig();

  config.marketing.newsletter.providers.beehiiv = false;

  return config;
}

/**
 * One cron pass over one newsletter campaign due ten minutes ago, of the recurring newsletter's settings.
 * @param {object} [options] - The instance's `config` and `env`, and the campaign's `recurrence`
 * @returns {Promise<object>} The campaign after it, everything that was asked, the reports and the log
 */
async function runDue({ config, env, recurrence } = {}) {
  const api = fakeProviderApi();
  const { doc } = recurringNewsletter();
  const own = await ownFirestore({ docs: {
    [CAMPAIGN_PATH]: { status: 'pending', type: 'email', generator: 'newsletter', sendAt: Math.round(Date.now() / 1000) - 600, settings: doc.settings, ...(recurrence ? { recurrence } : {}) },
  } });
  const reports = [];
  const mail = async (settings) => { reports.push(settings); return { status: 'sent' }; };
  const logs = await withCampaignCron(api, { admin: own.admin, config, env, mail }, async (pass, written) => {
    await pass();
    return written;
  });

  return {
    campaign: await own.read(CAMPAIGN_PATH),
    asked: [...api.aiCalls, ...[...api.calls, ...api.githubCalls()].map(({ method, url }) => `${method} ${url}`)],
    api,
    reports,
    logs,
  };
}

describe('A due newsletter on a brand that turned Beehiiv off', () => {
  for (const [keys, env] of [['both keys', SENDING], ['no Beehiiv key', NO_KEY]]) {
    test(`with ${keys} a weekly one moves on to its next date, and no issue is written`, async () => {
      const { campaign, asked, reports, logs } = await runDue({ config: beehiivOff(), env, recurrence: recurringNewsletter().doc.recurrence });

      assert.deepStrictEqual(asked, [], 'nobody is asked for anything');
      assert.deepStrictEqual(reports, [], 'and no report is mailed');
      assert.strictEqual(campaign.status, 'pending');
      assert.ok(campaign.sendAt > Date.now() / 1000, `it waits for a future date, got ${campaign.sendAt}`);
      assert.ok(logs.some((line) => line.includes(OFF_LINE)), `the log names the line: ${logs.join(' | ')}`);
    });
  }

  test('a one-time one is failed, its error naming the line', async () => {
    const { campaign, asked } = await runDue({ config: beehiivOff() });

    assert.strictEqual(campaign.status, 'failed');
    assert.strictEqual(campaign.error, `The newsletter is off (${OFF_LINE})`);
    assert.deepStrictEqual(asked, [], 'nobody is asked for anything');
  });
});

describe('A due newsletter on a brand with the newsletter on and no Beehiiv key', () => {
  test('the issue is still written, and the report mails it', async () => {
    const { api, reports, logs } = await runDue({ env: NO_KEY });

    assert.strictEqual(reports.length, 1, `one report is mailed; the cron logged: ${logs.join(' | ').slice(0, 2000)}`);
    assert.ok(JSON.stringify(reports[0]).includes(NEWSLETTER_FIXTURE.subject), 'it is of the issue the run wrote');
    assert.deepStrictEqual(api.beehiivPosts(), [], 'and nothing is posted');
  });
});
