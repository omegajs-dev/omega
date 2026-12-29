/**
 * Opening a stored campaign in the admin calendar's editor and saving it
 * untouched sends back what is stored: a template, a sender or an occurrence its
 * dropdown does not list, and a schedule on Sunday (day 0).
 *
 * The REAL editor runs in a page over the calendar layout's own form.
 */
const assert = require('node:assert/strict');
const { describe, test, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const { calendarPage } = require('../../../lib/calendar-page.js');

const SAVE = 'PUT /omega/marketing/campaigns';

/** A pending email campaign with these settings and fields. */
const campaign = (id, settings, fields = {}) => ({
  id,
  status: 'pending',
  sendAt: Math.floor(Date.UTC(2026, 11, 2, 14) / 1000),
  type: 'email',
  settings: { name: 'Stored', subject: 'Stored subject', providers: ['campaigns'], ...settings },
  ...fields,
});

/** What a dropdown has selected and every option it holds now. */
const dropdown = (_modules, id) => {
  const $select = document.getElementById(id);
  return { value: $select.value, options: [...$select.options].map(($option) => $option.text) };
};

/** Open the campaign, save it untouched, and answer the body the route was sent. */
async function savedUntouched(t, stored) {
  const { call, requests } = await calendarPage({ campaigns: [stored], routes: { [SAVE]: { json: { success: true } } } });

  await call(({ calendar }, id) => calendar.openCampaign(id), stored.id);
  await call(() => { document.getElementById('btn-save-campaign').click(); });
  await t.waitFor(() => assert.strictEqual(requests(SAVE).length, 1, 'the editor saved the campaign'), { timeout: SPAWN_TIMEOUT });

  return requests(SAVE)[0].body;
}

describe('calendar-stored-values', () => {
  test('a template and a sender no dropdown lists are sent back by a save', async (t) => {
    const body = await savedUntouched(t, campaign('order-1', { template: 'order', sender: 'security' }));

    assert.strictEqual(body.template, 'order');
    assert.strictEqual(body.sender, 'security');
  });

  test('a fifth-weekday schedule is sent back by a save', async (t) => {
    const recurrence = { pattern: 'monthly-weekday', nth: 5, day: 2, hour: 9, minute: 15 };
    const body = await savedUntouched(t, campaign('fifth-1', {}, { recurrence }));

    assert.deepStrictEqual(body.recurrence, recurrence);
  });

  for (const pattern of ['weekly', 'monthly-weekday']) {
    test(`a ${pattern} schedule on Sunday stays on Sunday`, async (t) => {
      const recurrence = { pattern, day: 0, hour: 14, minute: 0, ...(pattern === 'weekly' ? {} : { nth: 2 }) };
      const body = await savedUntouched(t, campaign('sunday-1', {}, { recurrence }));

      assert.deepStrictEqual(body.recurrence, recurrence);
    });
  }

  test('an option added for one campaign is text, and is gone for the next one opened', async () => {
    const markup = '<b>brand</b>';
    const { call } = await calendarPage({ campaigns: [campaign('brand-1', { sender: markup }), campaign('plain-1', { sender: 'hello' })] });
    const listed = (await call(dropdown, 'campaign-sender')).options;

    await call(({ calendar }, id) => calendar.openCampaign(id), 'brand-1');
    assert.deepStrictEqual(await call(dropdown, 'campaign-sender'), { value: markup, options: [...listed, markup] }, 'the stored sender is shown');

    await call(({ calendar }) => calendar.closeEditor());
    assert.deepStrictEqual(await call(dropdown, 'campaign-sender'), { value: 'marketing', options: listed }, 'a closed editor is back to its own list');

    await call(({ calendar }, id) => calendar.openCampaign(id), 'plain-1');
    assert.deepStrictEqual(await call(dropdown, 'campaign-sender'), { value: 'hello', options: listed }, 'the next campaign sees only the listed senders');
  });
});
