/**
 * A campaign saved from the admin calendar names its providers by the role
 * words the backend send matches (`campaigns`, `newsletter`), so a box ticked
 * on the page takes effect.
 *
 * The REAL editor runs in a page over the calendar layout's own form: the case
 * fills it, ticks one box and saves, and reads what the campaign route was sent.
 */
const assert = require('node:assert/strict');
const { describe, test, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const { calendarPage } = require('../../../lib/calendar-page.js');

const SAVE = 'POST /omega/marketing/campaigns';

const FILLED = {
  date: '2026-12-01',
  time: '10:00',
  'campaign.name': 'Calendar campaign',
  'campaign.subject': 'Calendar subject',
};

/** The providers a campaign is saved with when `box` is the one box ticked. */
async function savedProviders(t, box) {
  const { call, requests } = await calendarPage({ routes: { [SAVE]: { json: { success: true } } } });

  await call(({ calendar }, filled, id) => { calendar.saveCampaign(filled, id); }, FILLED, box);
  await t.waitFor(() => assert.strictEqual(requests(SAVE).length, 1, 'the editor saved the campaign'), { timeout: SPAWN_TIMEOUT });

  const { name, providers } = requests(SAVE)[0].body;
  assert.strictEqual(name, 'Calendar campaign', 'the campaign that was filled in');
  return providers;
}

describe('calendar-provider-roles', () => {
  test('each provider box saves one role word, and the two boxes are the two roles', async (t) => {
    const { call } = await calendarPage();
    const boxes = await call(() => [...document.querySelectorAll('#campaign-editor-form input[type="checkbox"][name^="campaign.providers"]')].map(($box) => $box.id));
    assert.strictEqual(boxes.length, 2, 'the editor offers one box per role');

    const saved = [];
    for (const box of boxes) saved.push(await savedProviders(t, box));

    assert.deepStrictEqual(saved.sort(), [['campaigns'], ['newsletter']], 'one ticked box saves one word, and the words are the roles the send matches');
  });
});
