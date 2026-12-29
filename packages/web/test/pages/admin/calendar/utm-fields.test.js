/**
 * The admin calendar's utm inputs are drawn from the one utm list
 * (`UTM_KEYS`, through `@omega.js/client/modules/attribution.js`), so a name
 * added to the list gets its input, is saved and is filled back in.
 *
 * The REAL editor runs in a page over the calendar layout's own form.
 */
const assert = require('node:assert/strict');
const { describe, test, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const { UTM_KEYS } = require('@omega.js/client/modules/attribution.js');
const { adminMarkup } = require('../../../lib/admin-markup.js');
const { calendarPage } = require('../../../lib/calendar-page.js');

const SAVE = 'POST /omega/marketing/campaigns';

/** Each input `#utm-fields` holds now, in page order. */
const utmInputs = () => [...document.querySelectorAll('#utm-fields input')].map(($input) => ({
  type: $input.type, name: $input.name, placeholder: $input.placeholder, value: $input.value,
}));

/** Every utm key empty but the ones given. */
const utmWith = (set) => Object.fromEntries(UTM_KEYS.map((key) => [key, set[key] || '']));

describe('calendar-utm-fields', () => {
  test('the booted page holds one text input per utm key, in list order', async () => {
    const { call } = await calendarPage();

    assert.deepStrictEqual(
      (await call(utmInputs)).map(({ type, name, placeholder }) => ({ type, name, placeholder })),
      UTM_KEYS.map((key) => ({ type: 'text', name: `campaign.utm.${key}`, placeholder: key })),
    );
  });

  test('each utm input stands in the campaign\'s form, whose `off` it takes, and gets no capital and no spell check', async () => {
    const { call } = await calendarPage();

    const inputs = await call(() => [...document.querySelectorAll('#utm-fields input')].map(($input) => ({
      form: $input.form?.id,
      autocomplete: $input.getAttribute('autocomplete') ?? $input.form?.getAttribute('autocomplete'),
      autocapitalize: $input.getAttribute('autocapitalize'),
      spellcheck: $input.getAttribute('spellcheck'),
    })));

    assert.deepStrictEqual(inputs, UTM_KEYS.map(() => ({
      form: 'campaign-editor-form', autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false',
    })));
  });

  test('a new campaign saves the utm typed in and names every other key empty', async (t) => {
    const { call, requests } = await calendarPage({ routes: { [SAVE]: { json: { success: true } } } });
    const filled = {
      date: '2026-12-01',
      time: '10:00',
      'campaign.name': 'Calendar campaign',
      'campaign.subject': 'Calendar subject',
      'campaign.utm.utm_source': 'meta',
    };

    await call(({ calendar }, typed) => { calendar.saveCampaign(typed, 'campaign-provider-campaigns'); }, filled);
    await t.waitFor(() => assert.strictEqual(requests(SAVE).length, 1, 'the editor saved the campaign'), { timeout: SPAWN_TIMEOUT });

    assert.deepStrictEqual(requests(SAVE)[0].body.utm, utmWith({ utm_source: 'meta' }));
  });

  test('a stored campaign opened in the editor fills its utm inputs', async () => {
    const stored = {
      id: 'launch-1',
      status: 'pending',
      sendAt: Math.floor(Date.UTC(2026, 11, 2, 14) / 1000),
      type: 'email',
      settings: { name: 'Launch', utm: { utm_campaign: 'launch' } },
    };
    const { call } = await calendarPage({ campaigns: [stored] });

    await call(({ calendar }, id) => calendar.openCampaign(id), stored.id);

    const values = Object.fromEntries((await call(utmInputs)).map(({ name, value }) => [name.replace('campaign.utm.', ''), value]));
    assert.deepStrictEqual(values, utmWith({ utm_campaign: 'launch' }));
  });

  test('a layout that still types utm inputs ends with one input per utm key', async () => {
    const anchor = '<div class="row g-2" id="utm-fields">';
    const typed = UTM_KEYS.map((key) => `<div class="col-md-6"><input type="text" name="campaign.utm.${key}" placeholder="${key}"></div>`).join('');
    const layout = adminMarkup('calendar/index');
    assert.ok(layout.includes(anchor), 'the layout has the utm row');

    const { call } = await calendarPage({ html: layout.replace(anchor, anchor + typed) });

    assert.deepStrictEqual((await call(utmInputs)).map(({ name }) => name), UTM_KEYS.map((key) => `campaign.utm.${key}`));
  });
});
