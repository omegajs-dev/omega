/**
 * The reasons a person picks from as they cancel a plan or ask for a refund, on the account page: in a
 * new order at each visit, so none is picked for standing first. The real sections over their own markup.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/web/test');
const { accountSection } = require('../../lib/account-markup.js');
const { accountPage, sectionModule } = require('../../lib/account-page.js');

// Each dialog by its section: the name its radios share, and every reason but "Other"
const DIALOGS = {
  billing: ['cancel_reason', [
    'Too expensive', 'Not using it enough', 'Missing features I need', 'Found a better alternative', 'Technical issues or bugs',
    'Just testing or temporary need',
  ]],
  refund: ['refund_reason', [
    'Charged by mistake', 'Not satisfied with the service', 'Too expensive', 'Found a better alternative', 'Technical issues or bugs',
    'Not using it enough', 'Billing or payment issue',
  ]],
};

describe('account-reasons', () => {
  for (const [name, [radios, reasons]] of Object.entries(DIALOGS)) {
    test(`each reason of the ${name} section stands there once, and "Other" is the last`, async () => {
      const { call } = await accountPage({ html: await accountSection(name), modules: { section: sectionModule(name) } });

      const shown = await call(async ({ section }, input) => {
        await section.init();
        return [...document.querySelectorAll(`input[name="${input}"]`)].map(({ value }) => value);
      }, radios);

      assert.strictEqual(shown.at(-1), 'Other');
      assert.deepStrictEqual(shown.slice(0, -1).sort(), [...reasons].sort());
    });
  }
});
