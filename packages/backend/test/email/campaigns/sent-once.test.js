/**
 * A campaign is never sent twice by the job's own recovery. A send that was started
 * and never confirmed is not repeated: a one-off ends `failed`, a recurring one
 * moves to its next occurrence with a `failed` history. A run that died before its
 * send is still sent once, and a history that cannot be stored is logged.
 *
 * The real cron over a project of the case's own on the emulator, one write failing
 * where the case says. The lease is aged between runs, as 30 minutes do.
 */
const assert = require('node:assert/strict');
const { describe, test, applyEnv } = require('@omega.js/backend/test');
const { fakeProviderApi, PROVIDER_KEYS, withCampaignCron, recurringNewsletter } = require('../../lib/_campaign-harness.js');
const { ownFirestore } = require('../../lib/_own-firestore.js');
const { failWrites, meetAtReads } = require('../../lib/_firestore-faults.js');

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

// A stale lease with no send started: a run that died before its send
const STALE = { status: 'processing', processingStartedAt: 1 };

const posts = (api) => api.beehiivPosts().length;
const singleSends = (api) => api.singleSends().length;
const pushes = (api, logs) => logs.filter((line) => line.startsWith('Captured batch')).length;

// A push is sent by FCM, which a testing run captures
const CAPTURED = { env: { TEST_EXTENDED_MODE: undefined } };

// The writes a case fails, each asked with a write's path and data
const HISTORY = (docPath, data) => [data.generatedFrom, data.recurringId].includes(CAMPAIGN_ID);
const END_STATE = (docPath, data) => docPath === CAMPAIGN_PATH && ['sent', 'pending', 'failed'].includes(data.status);
const SEND_START = (docPath, data) => docPath === CAMPAIGN_PATH && typeof data.sendStartedAt === 'number';

/**
 * Run `body` over one due campaign of the case's own, the cron ready to run.
 * @param {object} campaign - The campaign's type, settings and the like, over a pending one due 10 minutes ago
 * @param {function(object, string[]): number} sends - Counts the sends that went out
 * @param {object} [options]
 * @param {function(string, object): boolean} [options.fails] - The write that fails while `fault.on`
 * @param {object} [options.env] - The instance's own env, when the runs are not ones whose sends go out
 * @param {function(object): Promise<*>} body - Given `ran()`, one run answering the sends so far and the campaign;
 *   `pass()`, one bare run; `sends()`, the count so far; `age()`, which ages the lease; `history()`, the
 *   campaign's history docs; `fault`, `own`, `atReport` and `logs`
 * @returns {Promise<*>} What `body` answers
 */
async function withCampaign(campaign, sends, { fails, env } = {}, body) {
  const api = fakeProviderApi();
  const own = await ownFirestore({
    docs: {
      [CAMPAIGN_PATH]: { status: 'pending', sendAt: Math.round(Date.now() / 1000) - 600, ...campaign },
      [`notifications/${OWNER}`]: { token: OWNER, owner: OWNER, tags: [] },
    },
  });
  const fault = { on: Boolean(fails) };
  const atReport = [];
  const mail = async () => { atReport.push((await own.read(CAMPAIGN_PATH)).status); return { status: 'sent' }; };

  if (fails) failWrites(own.admin, (docPath, data) => fault.on && fails(docPath, data || {}));

  return withCampaignCron(api, { admin: own.admin, mail, env }, (pass, logs) => body({
    ran: async () => {
      await pass();
      return { sends: sends(api, logs), doc: await own.read(CAMPAIGN_PATH) };
    },
    pass,
    sends: () => sends(api, logs),
    age: () => own.admin.firestore().doc(CAMPAIGN_PATH).set({ processingStartedAt: 1 }, { merge: true }),
    history: async () => [...(await own.all())]
      .filter(([docPath, data]) => docPath !== CAMPAIGN_PATH && [data.generatedFrom, data.recurringId].includes(CAMPAIGN_ID))
      .map(([, data]) => data),
    fault,
    own,
    atReport,
    logs,
  }));
}

/** The cron twice over one due campaign, `fails` failing in the first run, its lease aged before the second. */
function runTwice(campaign, sends, { fails, env } = {}) {
  return withCampaign(campaign, sends, { fails, env }, async ({ ran, age, fault, ...rest }) => {
    const first = await ran();

    fault.on = false;
    await age();

    return { first, second: await ran(), ...rest };
  });
}

const logged = (logs) => `the cron logged: ${logs.join(' | ').slice(0, 3000)}`;

describe('A campaign that was sent is not sent again when its history cannot be stored', () => {
  for (const [name, campaign, sends, options] of [
    ['a one-off newsletter', NEWSLETTER, posts],
    ['a recurring newsletter', { ...NEWSLETTER, recurrence: WEEKLY }, posts],
    ['a recurring email', { ...EMAIL, recurrence: WEEKLY }, singleSends],
    ['a recurring push', { ...PUSH, recurrence: WEEKLY }, pushes, CAPTURED],
  ]) {
    test(name, async () => {
      const { first, second, logs } = await runTwice(campaign, sends, { fails: HISTORY, ...options });

      assert.strictEqual(first.sends, 1, `the first run sends it; ${logged(logs)}`);
      assert.strictEqual(second.sends, 1, `the second run sends nothing more; ${logged(logs)}`);

      assert.strictEqual(first.doc.status, campaign.recurrence ? 'pending' : 'sent', 'the first run ended the campaign');
      assert.strictEqual(first.doc.sendAt > Date.now() / 1000, Boolean(campaign.recurrence), 'a recurring one waits for its next occurrence');
      assert.ok(logs.some((line) => line.includes(CAMPAIGN_ID) && /history/.test(line) && /Firestore write .* failed/.test(line)), `the lost history is said, with its cause; ${logged(logs)}`);
    });
  }

  test('a newsletter is ended before its report goes out', async () => {
    const { atReport } = await runTwice(NEWSLETTER, posts, { fails: HISTORY });

    assert.deepStrictEqual(atReport, ['sent'], 'one report, for a campaign already ended');
  });
});

describe('A campaign whose result was never stored is not sent again by the recovery', () => {
  for (const [name, campaign, sends, options] of [
    ['a one-off email', EMAIL, singleSends],
    ['a one-off push', PUSH, pushes, CAPTURED],
    ['a one-off newsletter', NEWSLETTER, posts],
    ['a recurring email', { ...EMAIL, recurrence: WEEKLY }, singleSends],
    ['a recurring push', { ...PUSH, recurrence: WEEKLY }, pushes, CAPTURED],
    ['a recurring newsletter', { ...NEWSLETTER, recurrence: WEEKLY }, posts],
  ]) {
    test(name, async () => {
      const { first, second, history, logs } = await runTwice(campaign, sends, { fails: END_STATE, ...options });
      const startedAt = new Date(first.doc.sendStartedAt * 1000).toISOString();
      const named = (data) => data.status === 'failed' && String(data.error).includes(startedAt);

      assert.strictEqual(first.sends, 1, `the first run sends it; ${logged(logs)}`);
      assert.strictEqual(first.doc.status, 'processing', 'its end state was never stored');
      assert.strictEqual(typeof first.doc.sendStartedAt, 'number', 'the start of its send was');

      assert.strictEqual(second.sends, 1, `the run past the lease sends nothing more; ${logged(logs)}`);

      if (!campaign.recurrence) {
        assert.ok(named(second.doc), `a one-off ends failed, its error naming when its send started (${startedAt}); got ${second.doc.status}: ${second.doc.error}`);
        return;
      }

      assert.strictEqual(second.doc.status, 'pending', 'a recurring one waits again');
      assert.ok(second.doc.sendAt > Date.now() / 1000, 'for its next occurrence, in the future');
      assert.strictEqual((await history()).filter(named).length, 1, `one failed history carries the error naming ${startedAt}`);
    });
  }
});

describe('A campaign whose send never started is sent once', () => {
  for (const [name, campaign, sends, options] of [
    ['a stale email', { ...EMAIL, ...STALE }, singleSends],
    ['a stale push', { ...PUSH, ...STALE }, pushes, CAPTURED],
    ['a stale newsletter', { ...NEWSLETTER, ...STALE }, posts],
  ]) {
    test(`${name} with no send started is sent once`, async () => {
      const { run, logs } = await withCampaign(campaign, sends, options, async (world) => ({ run: await world.ran(), logs: world.logs }));

      assert.strictEqual(run.sends, 1, `the reclaimed campaign is sent; ${logged(logs)}`);
      assert.strictEqual(run.doc.status, 'sent');
    });
  }

  for (const [name, campaign, sends, options] of [
    ['an email', EMAIL, singleSends],
    ['a push', PUSH, pushes, CAPTURED],
    ['a newsletter', NEWSLETTER, posts],
  ]) {
    test(`${name} whose send start cannot be stored is sent once after the recovery`, async () => {
      const { first, second, logs } = await runTwice(campaign, sends, { fails: SEND_START, ...options });

      assert.strictEqual(first.sends, 0, `nothing is sent in the run that could not store its start; ${logged(logs)}`);
      assert.strictEqual(second.sends, 1, `the run past the lease sends it once; ${logged(logs)}`);
      assert.strictEqual(second.doc.status, 'sent');
    });
  }

  for (const [name, campaign, sends] of [
    ['a recurring email', { ...EMAIL, recurrence: WEEKLY }, singleSends],
    ['a recurring newsletter', { ...NEWSLETTER, recurrence: WEEKLY }, posts],
  ]) {
    test(`${name} sends its next occurrence when that run dies before its send`, async () => {
      const result = await withCampaign(campaign, sends, { fails: SEND_START }, async ({ ran, age, fault, own, logs }) => {
        fault.on = false;
        const ended = await ran();

        // Its next occurrence comes due, and the run for it dies before its send
        await own.admin.firestore().doc(CAMPAIGN_PATH).set({ sendAt: Math.round(Date.now() / 1000) - 600 }, { merge: true });
        fault.on = true;
        const died = await ran();

        fault.on = false;
        await age();

        return { ended, died, recovered: await ran(), logs };
      });

      assert.strictEqual(result.ended.sends, 1, `the first occurrence is sent; ${logged(result.logs)}`);
      assert.strictEqual(result.ended.doc.status, 'pending', 'and ended normally');
      assert.strictEqual(result.died.sends, 1, 'the dying run sends nothing');
      assert.strictEqual(result.recovered.sends, 2, `the next occurrence is still sent; ${logged(result.logs)}`);
    });
  }

  test('two overlapping runs that both find one stale campaign send it once', async () => {
    const { sent, logs } = await withCampaign({ ...EMAIL, ...STALE }, singleSends, {}, async (world) => {
      // Both runs hold at their read of the campaign until the other has read it too
      meetAtReads(world.own.admin, 2, [CAMPAIGN_PATH]);
      await Promise.all([world.pass(), world.pass()]);

      return { sent: world.sends(), logs: world.logs };
    });

    assert.strictEqual(sent, 1, `the campaign is sent once; ${logged(logs)}`);
  });
});
