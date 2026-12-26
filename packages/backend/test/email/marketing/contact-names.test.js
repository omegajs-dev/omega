/**
 * Test: the name a person joins the mailing lists with is a name, since a campaign may greet
 * by it. Whoever signs up or subscribes writes it, and may have typed somebody else's
 * address, so any other text stays off the lists.
 *
 * The real add() and sync() on a real instance; what each provider would be sent is kept.
 */
const assert = require('node:assert/strict');
const { describe, test, applyEnv } = require('@omega.js/backend/test');
const sendgrid = require('../../../dist/omega/libraries/email/providers/sendgrid.js');
const beehiiv = require('../../../dist/omega/libraries/email/providers/beehiiv.js');
const { resolveFieldValues } = require('../../../dist/omega/libraries/email/constants.js');
const { ownFirestore } = require('../../lib/_own-firestore.js');
const { ownOmega, ownContext } = require('../../lib/_own-omega.js');

// Both providers on: a role is off while its key is unset
applyEnv({ SENDGRID_API_KEY: 'sg-test-names', BEEHIIV_API_KEY: 'bh-test-names' });
const MARKETING = { campaigns: { enabled: true, providers: { sendgrid: {} } }, newsletter: { enabled: true, providers: { beehiiv: {} } } };

const EMAIL = 'contact.person@omegajs-test.dev';

/** What each provider was sent as the person's name while `call` ran on the mailer. */
async function namesSent(t, call) {
  const { admin } = await ownFirestore();
  // The extended lane alone reaches the providers in a testing run
  const { ctx } = ownContext(ownOmega({ admin, config: { marketing: MARKETING }, env: { TEST_EXTENDED_MODE: '1' } }));
  const sent = {};

  for (const [role, provider, noFields] of [['campaigns', sendgrid, {}], ['newsletter', beehiiv, []]]) {
    t.mock.method(provider, 'buildFields', async () => noFields);
    t.mock.method(provider, 'addContact', async ({ firstName, lastName }) => {
      sent[role] = [firstName, lastName];
      return { success: true };
    });
  }
  await call(ctx.email);

  return sent;
}

// Each way a person's name reaches the lists: an account's record, and the open newsletter form
const WAYS = {
  'an account': (first, last) => (mailer) => mailer.sync({ auth: { uid: 'names-1', email: EMAIL }, personal: { name: { first, last } } }),
  'the newsletter form': (firstName, lastName) => (mailer) => mailer.add({ email: EMAIL, firstName, lastName }),
};

describe('the name a contact joins the lists with', () => {
  for (const [way, joinAs] of Object.entries(WAYS)) {
    test(`from ${way} is the one that was written`, async (t) => {
      assert.deepStrictEqual(await namesSent(t, joinAs('Zoë', 'O\'Brien-Šimić')), { campaigns: ['Zoë', 'O\'Brien-Šimić'], newsletter: ['Zoë', 'O\'Brien-Šimić'] });
    });

    test(`from ${way} is none when a host or a link stands there`, async (t) => {
      assert.deepStrictEqual(await namesSent(t, joinAs('evil.example.com', '[Unlock](https://evil.example)')), { campaigns: ['', ''], newsletter: ['', ''] });
    });
  }

  test('is no field of the contact either when a host stands there, while the company stays as it was written', () => {
    const { user_personal_name_first: first, user_personal_name_last: last, user_personal_company: company } = resolveFieldValues({
      auth: { uid: 'names-1', email: EMAIL },
      personal: { name: { first: 'evil.example.com', last: 'Oakhurst' }, company: { name: 'Acme Inc.' } },
    }, {});

    assert.deepStrictEqual({ first, last, company }, { first: undefined, last: 'Oakhurst', company: 'Acme Inc.' });
  });
});
