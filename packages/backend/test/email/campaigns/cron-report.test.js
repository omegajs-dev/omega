/**
 * The frequent cron's newsletter run sends the internal report email after the
 * send: on success it names the Beehiiv post the send created, and on a coded
 * 400 it names the failure before the campaign is marked failed. The report's
 * inputs ride the generator's result but never reach the stored campaign.
 *
 * Plain-node: the real cron, generator and Marketing library against the fake
 * provider API and an in-memory store. Stubbed edges: the source resolver
 * answers one source, the AI and the asset upload are the harness's.
 */
const assert = require('node:assert/strict');
const { describe, test, withEnv } = require('@omega.js/backend/test');
const sourceResolver = require('../../../dist/omega/libraries/content/source-resolver.js');
const { loadHandler } = require('../../../dist/omega/libraries/load-handler.js');
const {
  fakeProviderApi,
  withProviderApi,
  campaignCtx,
  memoryAdmin,
  NEWSLETTER_FIXTURE,
  NEWSLETTER_SOURCES,
  newsletterAi,
  stubAssetUpload,
  recurringNewsletter,
} = require('../../lib/_campaign-harness.js');

const CAMPAIGN_ID = '_newsletter-run';
const NEWSLETTER_SETTINGS = recurringNewsletter().doc.settings;

/** A due one-off newsletter campaign, the recurring newsletter's settings plus `extra`. */
function newsletterCampaign(extra = {}) {
  const now = Math.round(Date.now() / 1000);
  const stamp = { timestamp: new Date(now * 1000).toISOString(), timestampUNIX: now };

  return {
    status: 'pending',
    type: 'email',
    generator: 'newsletter',
    sendAt: now - 600,
    settings: { ...NEWSLETTER_SETTINGS, ...extra },
    metadata: { created: stamp, updated: stamp },
  };
}

/** One cron pass over the seeded campaign; answers the store, the reports and the provider calls. */
async function runCron(campaign) {
  const api = fakeProviderApi();
  const store = memoryAdmin({ [`marketing-campaigns/${CAMPAIGN_ID}`]: campaign });
  const reports = [];
  let logs = [];
  const original = { resolveSources: sourceResolver.resolveSources, trackContentSource: sourceResolver.trackContentSource };

  // The generator captures these at load, so they are swapped before the cron loads it
  sourceResolver.resolveSources = async () => structuredClone(NEWSLETTER_SOURCES);
  sourceResolver.trackContentSource = async () => {};

  try {
    await withEnv({ GH_TOKEN: 'gh-test-token' }, () => withProviderApi(api, async (load) => {
      stubAssetUpload(load);

      const cron = loadHandler(require.resolve('../../../dist/omega/events/cron/frequent/marketing-campaigns.js'));
      const ctx = campaignCtx(load, {
        admin: store.admin,
        ai: { request: newsletterAi },
        email: { send: async (settings) => { reports.push(settings); return { status: 'sent' }; } },
      });

      logs = ctx.logs;
      await cron({ ctx, omega: ctx.omega });
    }));
  } finally {
    Object.assign(sourceResolver, original);
  }

  const campaigns = [...store.docs.entries()].filter(([docPath]) => docPath.startsWith('marketing-campaigns/'));

  return { api, store, reports, campaigns, logged: logs.join(' | ').slice(0, 2000) };
}

describe('The newsletter run reports after the send, and keeps the report out of the stored campaign', () => {
  test('the report names the post the send created, and no stored campaign carries the report', async () => {
    const { api, reports, campaigns, logged } = await runCron(newsletterCampaign());
    const posts = api.beehiivPosts();

    assert.strictEqual(posts.length, 1, `the run creates its one post; the cron logged: ${logged}`);

    const postId = posts[0].response.data.id;

    assert.strictEqual(reports.length, 1, `one report email is sent, got ${reports.length}`);
    assert.ok(JSON.stringify(reports[0]).includes(postId), `the report names the post ${postId}`);

    assert.strictEqual(campaigns.some(([, doc]) => doc.settings?.subject === NEWSLETTER_FIXTURE.subject), true, 'the generated settings are stored');

    for (const [docPath, doc] of campaigns) {
      assert.strictEqual(Boolean(doc.settings && 'report' in doc.settings), false, `${docPath} stores no report`);
    }
  });

  test('a coded 400 from the send is reported, naming the failure, and the campaign fails', async () => {
    // A segment key with no segment behind it: the send's permanent fault
    const { api, reports, store, logged } = await runCron(newsletterCampaign({ segments: ['subscription_freee'] }));

    assert.strictEqual(api.beehiivPosts().length, 0, 'nothing is posted');
    assert.strictEqual(reports.length, 1, `one report email is sent; the cron logged: ${logged}`);
    assert.ok(JSON.stringify(reports[0]).includes('subscription_freee'), 'the report names the failure');
    assert.strictEqual(store.docs.get(`marketing-campaigns/${CAMPAIGN_ID}`).status, 'failed', 'the campaign is marked failed');
  });
});
