/**
 * The frequent cron's newsletter run sends the internal report email after the
 * send: on success it names the Beehiiv post the send created, and on a coded
 * 400 it names the failure, the campaign marked failed. The report's inputs
 * ride the generator's result but never reach the stored campaign.
 *
 * The real cron, generator and Marketing library on a real instance, over a project of
 * the case's own on the emulator and the harness's fake of the clouds. The AI and the
 * report's mail are its two stand-ins on the ctx.
 */
const cheerio = require('cheerio');
const assert = require('node:assert/strict');
const { describe, test, applyEnv } = require('@omega.js/backend/test');
const {
  brandConfig,
  fakeProviderApi,
  PROVIDER_KEYS,
  withCampaignCron,
  NEWSLETTER_FIXTURE,
  recurringNewsletter,
} = require('../../lib/_campaign-harness.js');
const { buttonsOf } = require('../../lib/_mail-colors.js');
const { ownFirestore } = require('../../lib/_own-firestore.js');
const { stamp } = require('../../lib/_webhook-harness.js');
const { assertNoneHolds } = require('../../lib/_request-lines.js');

applyEnv(PROVIDER_KEYS);

const CAMPAIGN_ID = '_newsletter-run';
const NEWSLETTER_SETTINGS = recurringNewsletter().doc.settings;

/** A due one-off newsletter campaign, the recurring newsletter's settings plus `extra`. */
function newsletterCampaign(extra = {}) {
  const now = Math.round(Date.now() / 1000);

  return {
    status: 'pending',
    type: 'email',
    generator: 'newsletter',
    sendAt: now - 600,
    settings: { ...NEWSLETTER_SETTINGS, ...extra },
    metadata: { created: stamp(now), updated: stamp(now) },
  };
}

/**
 * One cron pass over the seeded campaign, on a brand whose `config` is the case's own when it
 * gives one, the model giving `answers`; answers its documents, the reports, the provider calls
 * and the lines.
 */
async function runCron(campaign, config = brandConfig(), answers) {
  const api = fakeProviderApi();
  const own = await ownFirestore({ docs: { [`marketing-campaigns/${CAMPAIGN_ID}`]: campaign } });
  const reports = [];
  const mail = async (settings) => { reports.push(settings); return { status: 'sent' }; };
  const logs = await withCampaignCron(api, { admin: own.admin, config, mail, answers }, async (pass, written) => {
    await pass();
    return written;
  });

  const campaigns = [...await own.all()].filter(([docPath]) => docPath.startsWith('marketing-campaigns/'));

  return { api, reports, campaigns, logs, logged: logs.join(' | ').slice(0, 2000) };
}

describe('The newsletter run reports after the send, and keeps the report out of the stored campaign', () => {
  test('the report names the post the send created, and no stored campaign carries the report', async () => {
    const { api, reports, campaigns, logged } = await runCron(newsletterCampaign());
    const posts = api.beehiivPosts();

    assert.strictEqual(posts.length, 1, `the run creates its one post; the cron logged: ${logged}`);

    const postId = posts[0].response.data.id;

    assert.strictEqual(reports.length, 1, `one report email is sent, got ${reports.length}`);
    assert.ok(JSON.stringify(reports[0]).includes(postId), `the report names the post ${postId}`);

    assert.strictEqual(campaigns.some(([, doc]) => doc.settings?.subject === NEWSLETTER_FIXTURE.subject), true, `the generated settings are stored; the cron logged: ${logged}`);

    for (const [docPath, doc] of campaigns) {
      assert.strictEqual(Boolean(doc.settings && 'report' in doc.settings), false, `${docPath} stores no report`);
    }
  });

  test('a coded 400 from the send is reported, naming the failure, and the campaign fails', async () => {
    // A segment key with no segment behind it: the send's permanent fault
    const { api, reports, campaigns, logged } = await runCron(newsletterCampaign({ segments: ['subscription_freee'] }));

    assert.strictEqual(api.beehiivPosts().length, 0, 'nothing is posted');
    assert.strictEqual(reports.length, 1, `one report email is sent; the cron logged: ${logged}`);
    assert.ok(JSON.stringify(reports[0]).includes('subscription_freee'), 'the report names the failure');
    assert.strictEqual(new Map(campaigns).get(`marketing-campaigns/${CAMPAIGN_ID}`).status, 'failed', 'the campaign is marked failed');
  });

  test('a config naming a newsletter template omega lacks fails the campaign in one pass, so no later run pays for it again', async () => {
    const config = brandConfig();
    config.marketing.newsletter.content.template = 'mosaic';

    const { api, campaigns, logged } = await runCron({ ...newsletterCampaign(), recurrence: { pattern: 'weekly', hour: 10, minute: 0, day: 1 } }, config);
    const campaign = new Map(campaigns).get(`marketing-campaigns/${CAMPAIGN_ID}`);

    assert.strictEqual(api.beehiivPosts().length, 0, 'nothing is posted');
    assert.strictEqual(campaign.status, 'failed', `the campaign ends as a permanent fault; the cron logged: ${logged}`);
    assert.match(campaign.error, /Unknown newsletter template "mosaic"/, 'and its document names the template');
  });

  test('a brand whose newsletter names its categories alone sends once, and the run is stored', async () => {
    // `tone` and `template` are optional, and Firestore refuses a history holding an undefined
    const config = brandConfig();
    config.marketing.newsletter.content = { categories: ['platforms'] };

    const { api, campaigns, logged } = await runCron(newsletterCampaign(), config);
    const stored = campaigns.map(([, doc]) => doc);
    const history = stored.filter((doc) => doc.generatedFrom === CAMPAIGN_ID);

    assert.strictEqual(api.beehiivPosts().length, 1, `the newsletter is sent once; the cron logged: ${logged}`);
    assert.strictEqual(history.length, 1, `its history is stored; the cron logged: ${logged}`);
    assert.strictEqual(history[0].status, 'sent');
    assert.match(history[0].assets.folderUrl, /\/newsletter-assets\/tree\/acme\/content\//, 'with the folder its assets were uploaded to');
    assert.deepStrictEqual(history[0].meta.config, { categories: ['platforms'], tone: null, template: null }, 'what the config leaves out is stored as null');
    assert.strictEqual(new Map(campaigns).get(`marketing-campaigns/${CAMPAIGN_ID}`).status, 'sent', 'and the campaign is ended');
  });

  test('the report\'s preview button is in the brand\'s color, under the words that read on it', async () => {
    const config = brandConfig();
    config.brand.color = '#FFD600';

    const { reports, logged } = await runCron(newsletterCampaign(), config);

    assert.strictEqual(reports.length, 1, `one report email is sent; the cron logged: ${logged}`);

    assert.deepStrictEqual(buttonsOf(cheerio.load(reports[0].data.content.message)), [{ label: 'Preview Newsletter', fill: '#ffd600', ink: '#111213' }]);
  });

  for (const [fault, code, said] of [
    ['that a later run tries again', undefined, 'Failed to process campaign:'],
    ['that ends the campaign', 400, 'marked failed:'],
  ]) {
    test(`a refusal of the model ${fault} is on a line, without the address it quotes`, async () => {
      const refusal = Object.assign(new Error('The account of owner@acme.test is closed.'), code ? { code } : {});

      const { logs, logged } = await runCron(newsletterCampaign(), brandConfig(), { refusal });

      assert.ok(logs.some((line) => line.includes(said) && line.includes('***')), logged);
      assertNoneHolds(logs, ['owner@acme.test']);
    });
  }
});
