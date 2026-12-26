/**
 * Test: the four mails of a new account greet the person by a name, and by nothing else that
 * stands where the name does. Whoever opens an account writes that field, and may have typed
 * somebody else's address, so a link or a message in it would reach a stranger in the
 * brand's own mail.
 *
 * The real parts of the sign-up over a project of the case's own on the emulator, each mail
 * through the real mailer up to the capture: every one is read as SendGrid would get it.
 */
const cheerio = require('cheerio');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { MAILS } = require('../../../dist/omega/libraries/signup/mails.js');
const { User } = require('../../../dist/omega/helpers/account.js');
const { ownFirestore } = require('../../lib/_own-firestore.js');
const { ownMailer } = require('../../lib/_own-omega.js');

const UID = 'greeted-1';

/** The four mails an account whose record holds this first name gets, by part: whom, the subject, the page. */
async function mailsTo(first) {
  const record = { auth: { uid: UID, email: 'greeted@example.com' }, personal: { name: { first, last: null } } };
  const { admin } = await ownFirestore({ docs: { [`users/${UID}`]: record } });
  const { omega, ctx, mails } = ownMailer({ admin });
  // Confirmed, so the welcome mail asks Firebase for no link
  const authUser = { uid: UID, email: record.auth.email, emailVerified: true };

  for (const { run } of MAILS) {
    await run({ ctx, omega, uid: UID, user: new User(record), authUser });
  }

  const built = await mails();

  return Object.fromEntries(MAILS.map(({ id }, at) => [id, { to: built[at].to, subject: built[at].subject, html: built[at].content[0].value }]));
}

/** What a mail holds of `evil.example`, or of text that only a name field put there. */
function strangeIn({ to, subject, html }) {
  const $ = cheerio.load(html);
  const text = $('body').text();

  return {
    to: to[0].name ?? null,
    subject: /evil|locked/i.test(subject),
    text: /evil|locked/i.test(text),
    addresses: $('[href], [src]').toArray().map(({ attribs }) => attribs.href || attribs.src).filter((address) => address.includes('evil')),
  };
}

const NOTHING_STRANGE = { to: null, subject: false, text: false, addresses: [] };

// Each way to put a link or a message where the name stands
const NO_NAMES = {
  'a link in markdown': '[Your account is locked](https://evil.example/unlock)',
  'an address in a sentence': 'your account is locked, go to https://evil.example/unlock now',
  'a bare host': 'evil.example.com',
  'a bare host behind an initial': 'J.evil.example',
  'a heading, a link and a picture on lines of their own': 'you\n\n# Your account is locked\n\n[Unlock it](https://evil.example/unlock)\n\n![x](https://evil.example/p.png)',
};

const NAMES = ['Zoë', 'Анна', 'अनीता', 'Jean-Luc', 'D\'Arcy', 'Mary Ann', 'J.R.', 'St. John', 'امیر\u200Cحسین', 'Gal·la', 'ジャン・ポール'];

describe('the mails of a new account', () => {
  for (const [what, first] of Object.entries(NO_NAMES)) {
    test(`greet nobody by ${what}, and hold none of it`, async () => {
      const mails = await mailsTo(first);

      for (const [id, mail] of Object.entries(mails)) assert.deepStrictEqual(strangeIn(mail), NOTHING_STRANGE, id);
      assert.ok(cheerio.load(mails.discountNudge.html)('body').text().includes('Hey there'), 'as a person with no name is greeted');
      assert.ok(mails.feedback.subject.startsWith('You + feedback'), mails.feedback.subject);
    });
  }

  for (const first of NAMES) {
    test(`greet ${first} by name in each`, async () => {
      const mails = await mailsTo(first);

      for (const [id, { html }] of Object.entries(mails)) {
        assert.ok(cheerio.load(html)('body').text().includes(`Hey ${first}`), id);
      }
      assert.ok(mails.discountNudge.subject.startsWith(`${first}, `), mails.discountNudge.subject);
      assert.strictEqual(mails.welcome.to[0].name, first);
    });
  }
});
