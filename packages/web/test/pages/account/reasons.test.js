/**
 * The reasons a person picks from as they cancel a plan or ask for a refund, on the account page: in a
 * new order at each visit, so none is picked for standing first. A refund wants one picked, a cancel does
 * without. The real sections over their own markup.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/web/test');
const { accountSection } = require('../../lib/account-markup.js');
const { accountPage, sectionModule } = require('../../lib/account-page.js');

// Each form by its section: its id, the name its radios share, whether one has to be picked, and every reason but "Other"
const FORMS = {
  billing: {
    form: '#cancel-subscription-form',
    radios: 'cancel_reason',
    isRequired: false,
    reasons: [
      'Too expensive', 'Not using it enough', 'Missing features I need', 'Found a better alternative', 'Technical issues or bugs',
      'Just testing or temporary need',
    ],
  },
  refund: {
    form: '#refund-form',
    radios: 'refund_reason',
    isRequired: true,
    reasons: [
      'Charged by mistake', 'Not satisfied with the service', 'Too expensive', 'Found a better alternative', 'Technical issues or bugs',
      'Not using it enough', 'Billing or payment issue',
    ],
  },
};

describe('account-reasons', () => {
  for (const [name, { form, radios, isRequired, reasons }] of Object.entries(FORMS)) {
    test(`each reason of the ${name} section stands there once, "Other" is the last, and ${isRequired ? 'one' : 'none'} has to be picked`, async () => {
      const { call } = await accountPage({ html: await accountSection(name), modules: { section: sectionModule(name) } });

      const shown = await call(async ({ section }, selector) => {
        await section.init();
        return [...document.querySelectorAll(`${selector} input[type="radio"]`)].map((input) => ({ reason: input.value, name: input.name, isRequired: input.required }));
      }, form);

      assert.strictEqual(shown.at(-1).reason, 'Other');
      assert.deepStrictEqual(shown.map(({ reason }) => reason).sort(), [...reasons, 'Other'].sort());
      assert.deepStrictEqual(shown.filter((one) => one.name !== radios || one.isRequired !== isRequired), []);
    });
  }
});
