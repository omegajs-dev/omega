/**
 * The admin calendar's campaign payload (`core/js/pages/admin/calendar/campaign-payload.js`)
 * always names `all`, ticked or not: an edit over PUT writes only the keys it is
 * sent, so a box left out of the payload would never turn a stored send-to-all off.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/web/test');

const { buildCampaignPayload } = require('../../../core/js/pages/admin/calendar/campaign-payload.js');

const FILLED = { name: 'Calendar campaign', subject: 'Calendar subject', date: '2026-12-01', time: '10:00' };

describe('calendar-campaign-payload', () => {
  test('an unticked send-to-all box is sent as all: false', () => {
    const payload = buildCampaignPayload({ campaign: { ...FILLED, all: false } });

    assert.strictEqual(payload.all, false, 'the payload turns send-to-all off');
  });

  test('a send-to-all box the form never filled is sent as all: false', () => {
    const payload = buildCampaignPayload({ campaign: FILLED });

    assert.strictEqual(payload.all, false, 'the payload turns send-to-all off');
  });

  test('a ticked send-to-all box is sent as all: true', () => {
    const payload = buildCampaignPayload({ campaign: { ...FILLED, all: true } });

    assert.strictEqual(payload.all, true, 'the payload turns send-to-all on');
  });
});
