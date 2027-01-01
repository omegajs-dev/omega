/**
 * How a person is mailed about the end of their account (deletion-mails.js) or about their data
 * request (its routes, and jobs/data-copy.js). It never rejects: what a mail tells of stands
 * without it.
 */
const { mailName } = require('../email/constants.js');

/**
 * Send a person one of these mails. One with no address gets none.
 * @param {object} ctx - Their own Context
 * @param {string} name - The function that writes the mail, which each line of the log opens with
 * @param {object} person - Their record, or their User
 * @param {object} mail - `preview`, `title`, `message` and `button`, what stands in it, and whatever
 *   else the mailer takes: `to`, `categories` and `subject` at least
 * @returns {Promise<void>}
 */
async function sendEmail(ctx, name, person, { preview, title, message, button, ...settings }) {
  if (!person.auth?.email) {
    ctx.log(`${name}(): Skipped, the account has no address`);
    return;
  }

  try {
    const { status } = await ctx.email.send({
      sender: 'account',
      template: 'card',
      copy: true,
      ...settings,
      data: { email: { preview }, content: { title, message, ...(button && { button }) } },
    });

    ctx.log(`${name}(): Success, status=${status}`);
  } catch (e) {
    ctx.error(`${name}(): Failed: ${e.message}`);
  }
}

/**
 * The button that leads to the account page.
 * @param {object} ctx - The person's own Context
 * @param {string} [section] - The section it opens there, `#data-request` say
 * @returns {{ text: string, url: string }}
 */
function accountButton({ omega }, section = '') {
  return { text: 'Open my account', url: `${omega.getWebsiteUrl()}/dashboard/account${section}` };
}

/**
 * How such a mail begins: by the person's first name where omega has one.
 * @param {object} person - Their record, or their User
 * @param {string} [word] - The first word after it
 * @returns {string} `Hey Ada, your`, or `Your`
 */
function greetingOf({ personal }, word = 'your') {
  const firstName = mailName(personal?.name?.first);

  return firstName ? `Hey ${firstName}, ${word}` : `${word[0].toUpperCase()}${word.slice(1)}`;
}

module.exports = { sendEmail, accountButton, greetingOf };
