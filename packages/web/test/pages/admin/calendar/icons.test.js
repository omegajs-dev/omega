/**
 * The admin calendar's renderer (`core/js/pages/admin/calendar/`) and the two
 * icon maps it draws from: the view-mode toolbar and a campaign's status mark.
 *
 * Both maps carry the FULL Font Awesome class string and the emit adds only the
 * size, so a map entry can name any family the brand's set carries. The REAL
 * calendar is drawn in a page, so the map and the emit are proven together.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/web/test');
const { calendarPage } = require('../../../lib/calendar-page.js');

describe('calendar-icons', () => {
  test('the view-mode toolbar and the campaign pills emit their map entries verbatim', async () => {
    // Today, so the month on screen holds both.
    const sendAt = Math.floor(Date.now() / 1000);
    const { call } = await calendarPage({
      campaigns: [
        { id: 'c1', status: 'sent', sendAt, type: 'email', settings: { name: 'Launch' } },
        { id: 'c2', status: 'pending', sendAt, type: 'push', settings: { name: 'Nudge' } },
      ],
    });

    const { views, pills } = await call(() => {
      const icons = ($el) => [...$el.querySelectorAll('i')].map(($icon) => $icon.className);
      const byKey = (selector, key) => Object.fromEntries([...document.querySelectorAll(selector)].map(($el) => [$el.dataset[key], icons($el)]));

      return { views: byKey('[data-calendar-view]', 'calendarView'), pills: byKey('[data-campaign-id]', 'campaignId') };
    });

    assert.deepStrictEqual(views.month, ['fa-solid fa-calendar fa-sm']);
    assert.deepStrictEqual(views.week, ['fa-solid fa-calendar-week fa-sm']);

    assert.deepStrictEqual(pills.c1, ['fa-solid fa-circle-check fa-xs', 'fa-solid fa-envelope fa-xs'], 'the status map\'s class string, as authored, and nothing wraps it a second time');
    assert.deepStrictEqual(pills.c2, ['fa-solid fa-bell fa-xs'], 'a pending campaign carries no status mark at all');
  });
});
