/**
 * The three mails about the end of an account: it waits to be deleted, something holds it, it is
 * gone. None rejects (send-email.js), and none names a number of days, or a day to come.
 * docs/backend/personal-data.md
 */
const { escapeMarkdown } = require('../email/constants.js');
const { sendEmail, accountButton, greetingOf } = require('./send-email.js');

// What to do for somebody whose session another person has
const IF_NOT_YOU = 'If you did not ask for this, somebody else may be signed in to your account. Press "Keep my account", sign out of all sessions there, and change your password.';

const listOf = (lines) => lines.map((line) => `- ${line}`).join('\n');

const accountLines = (uid, { auth }) => listOf([`**Account email:** ${auth.email}`, `**Account UID:** ${uid}`]);

// A person's own words, which can hold a link
const reasonLine = (reason) => (reason ? `\n\n**Reason provided:** ${escapeMarkdown(reason)}` : '');

const cancelledLine = ({ id }) => `\n\nYour data request #${id} was still open and is cancelled. "Keep my account" does not bring it back: ask for it again on your account page.`;

/**
 * What goes and what stays, a line each: a kept collection has its line only where it is kept.
 * @param {Object<string, object>} records - The config's `records`, a rule for each collection
 * @returns {string[]}
 */
function whatBecomesOfIt(records) {
  const kept = Object.keys(records).filter((collection) => records[collection].keep);
  const isPayment = (collection) => collection.startsWith('payments-');

  return [
    'Your profile, your content and your data requests go.',
    ...(kept.some(isPayment) ? ["Records of your payments stay for our books, with the amount, the date and the payment service's number. Your account, address and name are taken out of them."] : []),
    ...(kept.every(isPayment) ? [] : ['What somebody else still needs stays, without you in it.']),
  ];
}

/**
 * Say that an account waits to be deleted, and how to keep it.
 * @param {object} options
 * @param {object} options.ctx - The account's own Context
 * @param {string} options.uid - The account
 * @param {object} options.record - Its record
 * @param {object[]} options.cancelled - The data requests that were cancelled with it
 * @param {string} [options.reason] - Why, in the person's own words
 * @returns {Promise<void>}
 */
function sendAskedEmail({ ctx, uid, record, cancelled, reason }) {
  const { brand, records } = ctx.omega.config;

  return sendEmail(ctx, 'sendAskedEmail', record, {
    // Their record says the address, which no browser can change
    to: uid,
    categories: ['account/delete-request'],
    subject: `Your ${brand.name} account will be deleted`,
    preview: `Your ${brand.name} account will be deleted. Until it is done, you can keep it.`,
    title: 'Your account will be deleted',
    message: `${greetingOf(record)} **${brand.name}** account will be deleted, as you asked. This can take up to the longest time the law allows. Until it is done, your account works as before and you can keep it.

To keep it, open your account page and press "Keep my account".

${listOf(whatBecomesOfIt(records))}${cancelled.map(cancelledLine).join('')}${reasonLine(reason)}

${accountLines(uid, record)}

${IF_NOT_YOU}`,
    button: accountButton(ctx),
  });
}

/**
 * Say what keeps an account from being deleted.
 * @param {object} options
 * @param {object} options.ctx - The account's own Context
 * @param {string} options.uid - The account
 * @param {object} options.record - Its record
 * @param {string} options.message - The sentence of the check (may-end.js)
 * @returns {Promise<void>}
 */
function sendHeldEmail({ ctx, uid, record, message }) {
  const { brand } = ctx.omega.config;

  return sendEmail(ctx, 'sendHeldEmail', record, {
    to: uid,
    categories: ['account/delete-held'],
    subject: `Your ${brand.name} account has not been deleted yet`,
    preview: `Something still keeps your ${brand.name} account from being deleted.`,
    title: 'Your account has not been deleted yet',
    message: `${greetingOf(record)} **${brand.name}** account has not been deleted yet. ${escapeMarkdown(message)}

We go on asking whether it can be deleted. Once nothing holds it any more, the wait begins anew, and we mail you.

If you want to keep your account, open your account page and press "Keep my account".

${accountLines(uid, record)}

${IF_NOT_YOU}`,
    button: accountButton(ctx),
  });
}

/**
 * Say that an account is deleted.
 * @param {object} options
 * @param {object} options.ctx - The account's own Context
 * @param {string} options.uid - The account
 * @param {object} options.record - Its record, whose address the mail goes to
 * @param {string} [options.reason] - Why, in the words of whoever deleted it
 * @returns {Promise<void>}
 */
function sendDeletedEmail({ ctx, uid, record, reason }) {
  const { brand, records } = ctx.omega.config;

  return sendEmail(ctx, 'sendDeletedEmail', record, {
    to: record.auth.email,
    categories: ['account/delete'],
    // Its own copy in the database would be the one record left with the person's address
    record: false,
    subject: `Your ${brand.name} account has been deleted`,
    preview: `Your ${brand.name} account has been deleted.`,
    title: 'Account deleted',
    message: `${greetingOf(record)} **${brand.name}** account is deleted, and you can no longer sign in. What we stored for you is being deleted now. This cannot be undone.

${listOf(whatBecomesOfIt(records))}${reasonLine(reason)}

**Deletion details:**

${accountLines(uid, record)}
- **Deletion date:** ${new Date().toUTCString()}

If you did not request this deletion, please contact us immediately by replying to this email.

If you wish to use ${brand.name} again in the future, you are welcome to create a new account at any time.`,
  });
}

module.exports = { sendAskedEmail, sendHeldEmail, sendDeletedEmail };
