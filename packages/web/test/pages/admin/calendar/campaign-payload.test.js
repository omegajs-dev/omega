/**
 * The admin calendar's campaign payload (`core/js/pages/admin/calendar/campaign-payload.js`)
 * names every field the editor shows, blank or not: an edit over PUT writes only the
 * keys it is sent and removes each one sent empty, so a field left out of the payload
 * could never be cleared or turned off.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/web/test');

const { buildCampaignPayload } = require('../../../../core/js/pages/admin/calendar/campaign-payload.js');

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

  test('every blank field is named empty, so an edit clears it', () => {
    const payload = buildCampaignPayload({ campaign: {
      ...FILLED, type: 'email', lists: '', segments: '', excludeSegments: '', categories: '', group: '',
      preheader: '', content: '', discountCode: '', recurring: false, providers: { campaigns: false, newsletter: false },
      utm: { utm_source: '', utm_medium: '', utm_campaign: '', utm_term: '', utm_content: '' },
    } });

    assert.deepStrictEqual(payload.lists, []);
    assert.deepStrictEqual(payload.segments, []);
    assert.deepStrictEqual(payload.excludeSegments, []);
    assert.deepStrictEqual(payload.categories, []);
    assert.strictEqual(payload.group, '');
    assert.deepStrictEqual(payload.providers, [], 'no provider ticked');
    assert.strictEqual(payload.preheader, '');
    assert.strictEqual(payload.recurrence, null, 'recurring unticked');
    assert.deepStrictEqual(payload.utm, { utm_source: '', utm_medium: '', utm_campaign: '', utm_term: '', utm_content: '' });
    assert.deepStrictEqual(payload.data, { content: { message: '', discountCode: '' } });
  });

  test('the default card template is named, so a campaign can be set back to it', () => {
    const payload = buildCampaignPayload({ campaign: { ...FILLED, type: 'email', template: 'card' } });

    assert.strictEqual(payload.template, 'card');
  });

  test('day 0 is Sunday on a weekday schedule, and 1 where the day is missing or is one of the month', () => {
    const dayOf = (recurrence) => buildCampaignPayload({ campaign: { ...FILLED, recurring: true, recurrence } }).recurrence.day;

    assert.strictEqual(dayOf({ pattern: 'weekly', day: '0' }), 0);
    assert.strictEqual(dayOf({ pattern: 'monthly-weekday', day: '0' }), 0);
    assert.strictEqual(dayOf({ pattern: 'weekly', day: '' }), 1);
    assert.strictEqual(dayOf({ pattern: 'monthly', day: '0' }), 1);
    assert.strictEqual(dayOf({ pattern: 'monthly', day: '15' }), 15);
  });

  test('a push campaign names its push fields empty and no email field', () => {
    const payload = buildCampaignPayload({ campaign: { ...FILLED, type: 'push', icon: '', clickAction: '', filters: { tags: '', owner: '' } } });

    assert.strictEqual(payload.icon, '');
    assert.strictEqual(payload.clickAction, '');
    assert.deepStrictEqual(payload.filters, { tags: [], owner: '' });
    for (const key of ['preheader', 'data', 'template', 'sender']) {
      assert.strictEqual(key in payload, false, `no ${key}`);
    }
  });
});
