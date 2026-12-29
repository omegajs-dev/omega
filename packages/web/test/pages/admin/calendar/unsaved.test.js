/**
 * The admin calendar's editor has three submit buttons, and only one of them saves. After the
 * other two the words typed are still unsaved, so the page asks before it is left.
 *
 * The real editor runs in a page over the calendar layout's own form.
 */
const assert = require('node:assert/strict');
const { describe, test, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const { calendarPage } = require('../../../lib/calendar-page.js');

const wait = { timeout: SPAWN_TIMEOUT };

const TEST = 'POST /omega/marketing/campaigns';
const SAVE = 'PUT /omega/marketing/campaigns';

const STORED = {
  id: 'stored-1',
  status: 'pending',
  sendAt: Math.floor(Date.UTC(2026, 11, 2, 14) / 1000),
  type: 'email',
  settings: { name: 'Stored', subject: 'Stored subject', providers: ['campaigns'] },
};

describe('calendar-unsaved', () => {
  test('the page asks before it is left after a delete that was taken back and after a test, and not after a save', async (t) => {
    const { call, page, requests } = await calendarPage({
      campaigns: [STORED], routes: { [TEST]: { json: { success: true } }, [SAVE]: { json: { success: true } } },
    });
    const asked = [];
    page.on('dialog', (dialog) => { asked.push(dialog.type()); dialog.dismiss(); });
    /** Press a button of the editor, wait for what it does and for the form, and say whether the page asks and what the name reads. */
    const after = async (id, done) => {
      await call((loaded, button) => { document.getElementById(button).click(); }, id);
      await t.waitFor(done, wait);
      await page.waitForSelector('#campaign-editor-form[data-form-state="ready"]', wait);

      return call(() => ({
        asks: !window.dispatchEvent(new Event('beforeunload', { cancelable: true })),
        name: document.getElementById('campaign-name').value,
      }));
    };
    await call(({ calendar }, id) => calendar.openCampaign(id), STORED.id);
    await page.type('#campaign-name', '!');

    const typed = { asks: true, name: 'Stored!' };
    assert.deepStrictEqual(await after('btn-delete-campaign', () => assert.deepStrictEqual(asked, ['confirm'])), typed);
    assert.deepStrictEqual(await after('btn-send-test', () => assert.strictEqual(requests(TEST).length, 1)), typed);
    assert.strictEqual((await after('btn-save-campaign', () => assert.strictEqual(requests(SAVE).length, 1))).asks, false);
  });
});
