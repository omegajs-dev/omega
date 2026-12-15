/**
 * A campaign whose send answered is never sent again because a write after the
 * send failed: its end state (the next occurrence, or `sent`) lands first, so the
 * stale-lease reclaim has nothing of it to take, and a history that cannot be
 * stored is logged.
 *
 * The real cron, twice, over a project of the case's own on the emulator, whose
 * one history write fails. The lease is aged between the two, as 30 minutes do.
 */
const assert = require('node:assert/strict');
const { describe, test, applyEnv } = require('@omega.js/backend/test');
const { fakeProviderApi, PROVIDER_KEYS, withCampaignCron, recurringNewsletter } = require('../../lib/_campaign-harness.js');
const { ownFirestore } = require('../../lib/_own-firestore.js');
const { failWrites } = require('../../lib/_firestore-faults.js');

applyEnv(PROVIDER_KEYS);

const CAMPAIGN_ID = '_test-sent-once';
const CAMPAIGN_PATH = `marketing-campaigns/${CAMPAIGN_ID}`;
const WEEKLY = { pattern: 'weekly', hour: 10, minute: 0, day: 1 };
const OWNER = '_test-sent-once-owner';

const NEWSLETTER = { type: 'email', generator: 'newsletter', settings: recurringNewsletter().doc.settings };
const EMAIL = {
  type: 'email',
  settings: { name: '[TEST] Sent once', subject: 'Sent once', template: 'card', data: { content: { title: 'Hi', message: 'Hello' } }, providers: ['campaigns'] },
};
const PUSH = { type: 'push', settings: { name: '[TEST] Sent once', subject: 'Sent once', filters: { owner: OWNER } } };

const posts = (api) => api.beehiivPosts().length;
const singleSends = (api) => api.singleSends().length;
const pushes = (api, logs) => logs.filter((line) => line.startsWith('Captured batch')).length;

/**
 * The cron twice over one due campaign, its history write failing in the first
 * run and its lease aged before the second.
 * @param {object} campaign - The campaign's type, settings and the like
 * @param {function(object, string[]): number} sends - Counts the sends that went out
 * @param {{env?: object}} [options] - The instance's own env, when the runs are not ones whose sends go out
 * @returns {Promise<{first: object, second: object, atReport: string[], logs: string[]}>} After each run, the sends so far
 *   and the campaign; its status as each report email went out; and what the cron logged
 */
async function runTwice(campaign, sends, { env } = {}) {
  const api = fakeProviderApi();
  const own = await ownFirestore({
    docs: {
      [CAMPAIGN_PATH]: { status: 'pending', sendAt: Math.round(Date.now() / 1000) - 600, ...campaign },
      [`notifications/${OWNER}`]: { token: OWNER, owner: OWNER, tags: [] },
    },
  });
  const fault = { on: true };
  const atReport = [];
  const mail = async () => { atReport.push((await own.read(CAMPAIGN_PATH)).status); return { status: 'sent' }; };

  failWrites(own.admin, (docPath, data) => fault.on && [data.generatedFrom, data.recurringId].includes(CAMPAIGN_ID));

  return withCampaignCron(api, { admin: own.admin, mail, env }, async (pass, logs) => {
    const ran = async () => {
      await pass();
      return { sends: sends(api, logs), doc: await own.read(CAMPAIGN_PATH) };
    };
    const first = await ran();

    fault.on = false;
    await own.admin.firestore().doc(CAMPAIGN_PATH).set({ processingStartedAt: 1 }, { merge: true });

    return { first, second: await ran(), atReport, logs };
  });
}

describe('A campaign that was sent is not sent again when its history cannot be stored', () => {
  for (const [name, campaign, sends, options] of [
    ['a one-off newsletter', NEWSLETTER, posts],
    ['a recurring newsletter', { ...NEWSLETTER, recurrence: WEEKLY }, posts],
    ['a recurring email', { ...EMAIL, recurrence: WEEKLY }, singleSends],
    // A push is sent by FCM, which a testing run captures
    ['a recurring push', { ...PUSH, recurrence: WEEKLY }, pushes, { env: { TEST_EXTENDED_MODE: undefined } }],
  ]) {
    test(name, async () => {
      const { first, second, logs } = await runTwice(campaign, sends, options);
      const logged = `the cron logged: ${logs.join(' | ').slice(0, 3000)}`;

      assert.strictEqual(first.sends, 1, `the first run sends it; ${logged}`);
      assert.strictEqual(second.sends, 1, `the second run sends nothing more; ${logged}`);

      assert.strictEqual(first.doc.status, campaign.recurrence ? 'pending' : 'sent', 'the first run ended the campaign');
      assert.strictEqual(first.doc.sendAt > Date.now() / 1000, Boolean(campaign.recurrence), 'a recurring one waits for its next occurrence');
      assert.ok(logs.some((line) => line.includes(CAMPAIGN_ID) && /history/.test(line) && /Firestore write .* failed/.test(line)), `the lost history is said, with its cause; ${logged}`);
    });
  }

  test('a newsletter is ended before its report goes out', async () => {
    const { atReport } = await runTwice(NEWSLETTER, posts);

    assert.deepStrictEqual(atReport, ['sent'], 'one report, for a campaign already ended');
  });
});
