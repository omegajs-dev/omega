/**
 * One reading of a send time, `prepare.normalizeSendAt()`, for every send path: the
 * transactional mailer, the campaign route and `sendCampaign`, whose two providers
 * are each handed the same UTC instant.
 *
 * Plain-node: the real prepare module and Marketing library against the fake provider
 * API in _campaign-harness.js, so what is asserted is what each provider was sent.
 * The file runs in Los Angeles, so a time read in local time shows.
 */
const assert = require('node:assert/strict');
const { describe, test, applyEnv } = require('@omega.js/backend/test');
const { normalizeSendAt } = require('../../dist/omega/libraries/email/prepare.js');
const { fakeProviderApi, PROVIDER_KEYS, withProviderApi, campaignCtx } = require('../lib/_campaign-harness.js');

applyEnv({ ...PROVIDER_KEYS, TZ: 'America/Los_Angeles' });

// Three in the morning UTC on New Year's Day, still New Year's Eve in Los Angeles
const DUE = 4070919600;

const CAMPAIGN = {
  name: '[TEST] Scheduled',
  subject: 'Scheduled',
  template: 'card',
  data: { content: { title: 'Scheduled', message: 'A body for the schedule.' } },
};

describe('normalizeSendAt: the unix second a send is due', () => {
  test('a date string with no offset is UTC', () => {
    assert.strictEqual(normalizeSendAt('2099-01-01T03:00:00'), DUE, 'three in the morning UTC, never in Los Angeles');
    assert.strictEqual(normalizeSendAt('2099-01-01T03:00:00Z'), DUE, 'and the same instant written with its offset');
  });

  test('a unix second is kept, as a number or a digit string', () => {
    assert.strictEqual(normalizeSendAt(DUE), DUE);
    assert.strictEqual(normalizeSendAt(String(DUE)), DUE);
  });

  test('a millisecond count is read as its second, as a number or a digit string', () => {
    assert.strictEqual(normalizeSendAt(DUE * 1000), DUE);
    assert.strictEqual(normalizeSendAt(String(DUE * 1000)), DUE);
  });

  test('none, now and an unreadable string answer null: send now', () => {
    for (const sendAt of [undefined, null, '', 0, 'now', 'next tuesday']) {
      assert.strictEqual(normalizeSendAt(sendAt), null, `${JSON.stringify(sendAt)} sends now`);
    }
  });
});

describe('sendCampaign: every provider is handed the one UTC instant', () => {
  test('a no-offset string, a unix second and a millisecond count each schedule 03:00 UTC', async () => {
    for (const sendAt of ['2099-01-01T03:00:00', DUE, DUE * 1000]) {
      const api = fakeProviderApi();
      await withProviderApi(api, () => campaignCtx().ctx.email.sendCampaign({ ...CAMPAIGN, sendAt }));
      const schedule = api.calls.find((call) => call.method === 'PUT' && /\/schedule$/.test(call.url));

      assert.strictEqual(schedule.body.send_at, '2099-01-01T03:00:00.000Z', `SendGrid schedules ${JSON.stringify(sendAt)} at 03:00 UTC`);
      assert.strictEqual(api.beehiivPosts()[0].body.scheduled_at, '2099-01-01T03:00:00.000Z', `Beehiiv schedules ${JSON.stringify(sendAt)} at 03:00 UTC`);
    }
  });
});
