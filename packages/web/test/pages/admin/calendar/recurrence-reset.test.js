/**
 * Closing the admin calendar's editor puts the recurrence controls back to a
 * fresh monthly schedule, so the next campaign opened never reads the last
 * one's weekday hint and day range.
 *
 * The REAL editor runs in a page over the calendar layout's own form.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/web/test');
const { calendarPage } = require('../../../lib/calendar-page.js');

const WEEKLY = {
  id: 'weekly-1',
  status: 'pending',
  sendAt: Math.floor(Date.UTC(2026, 11, 2, 14) / 1000),
  type: 'email',
  settings: { name: 'Weekly digest' },
  recurrence: { pattern: 'weekly', day: 3, hour: 14, minute: 0 },
};

/** What the recurrence day controls read now. */
const dayControls = () => ({
  hint: document.getElementById('recurrence-day-hint').textContent,
  max: document.getElementById('campaign-recurrence-day').max,
});

describe('calendar-recurrence-reset', () => {
  test('closing the editor on a weekly campaign resets the day controls to monthly', async () => {
    const { call } = await calendarPage({ campaigns: [WEEKLY] });

    await call(({ calendar }, id) => calendar.openCampaign(id), WEEKLY.id);
    assert.deepStrictEqual(await call(dayControls), { hint: '(of week, 0=Sun)', max: '6' }, 'the weekly campaign reads a day of the week');

    await call(({ calendar }) => calendar.closeEditor());
    assert.deepStrictEqual(await call(dayControls), { hint: '(of month)', max: '31' }, 'the closed editor reads a day of the month again');
  });
});
