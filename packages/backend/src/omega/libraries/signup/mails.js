/**
 * The mails a new account gets, each a sign-up part of its own: `{ id, run }`
 * (libraries/signup/index.js). The later ones are timed from the moment they are sent off.
 *
 * A testing run needs no gate here: the mailer's own seam captures a send instead of
 * delivering it, so these run for real in every environment and a broken one fails a test.
 */
const moment = require('moment');
const { confirmButton } = require('../confirm-address.js');
const { isCapturing } = require('../capture-gate.js');
const { mailName } = require('../email/constants.js');

/**
 * Why no mail can ever reach this person, or null. Trying again changes neither, so the part
 * is done: a provider that is there and refuses is a failure, and is tried again.
 */
function noMail({ ctx, omega, user }) {
  if (!user.email) {
    return 'the account has no address';
  }

  // A captured send needs no provider
  return isCapturing(ctx) || omega.env.has('SENDGRID_API_KEY') ? null : 'the brand has no mail provider (SENDGRID_API_KEY)';
}

/**
 * A sign-up part that sends one mail to the person who signed up.
 *
 * @param {string} id - The part's id
 * @param {function(object): object|Promise<object>} settingsOf - The mail, from what a part is run with
 * @returns {{ id: string, run: function(object): Promise<void> }}
 */
function mailPart(id, settingsOf) {
  return {
    id,
    run: async (part) => {
      const { ctx, uid } = part;
      const reason = noMail(part);

      if (reason) {
        ctx.log(`Mail ${id} to ${uid} skipped: ${reason}`);
        return;
      }

      await ctx.email.send({ to: uid, sender: 'hello', template: 'card', copy: false, ...await settingsOf(part) });
    },
  };
}

const firstNameOf = (user) => mailName(user.personal.name.first);

/**
 * The welcome, at once. It carries the button that confirms the address, when it is not confirmed.
 */
async function welcome({ ctx, omega, user, authUser }) {
  const brandName = omega.config.brand.name;
  const firstName = firstNameOf(user);
  const button = await confirmButton({ ctx, omega, authUser });

  return {
    categories: ['account/welcome'],
    subject: `Welcome to ${brandName}!`,
    data: {
      email: {
        preview: `Welcome aboard! The ${brandName} team is here to make sure your journey with us gets off to a great start.`,
      },
      content: {
        title: `Welcome to ${brandName}!`,
        message: `${firstName ? `Hey ${firstName}, welcome` : 'Welcome'} aboard!

All of us at **${brandName}** are thrilled to have you with us. Your journey begins today, and we are committed to supporting you every step of the way.

We are dedicated to ensuring your experience is exceptional. Feel free to reply directly to this email with any questions you may have.

Thank you for choosing **${brandName}**. Here's to new beginnings!`,
        ...(button ? { button } : {}),
      },
    },
  };
}

/**
 * A discount code in exchange for a reply, 24 hours in, and the reply is the goal: it is a
 * strong sender-reputation signal. Nothing here answers one or issues the code. It has to
 * read fine on any plan, and spam-trigger words ("free", "claim", "bonus") stay out of the subject.
 */
function discountNudge({ omega, user }) {
  const brandName = omega.config.brand.name;
  const firstName = firstNameOf(user);

  return {
    categories: ['engagement/discount-nudge'],
    subject: firstName ? `${firstName}, we've got something for you 🎁` : `We've got something for you 🎁`,
    sendAt: moment.utc().add(24, 'hours').unix(),
    data: {
      email: {
        preview: `Just checking in from ${brandName}, with a little thank-you for you.`,
      },
      content: {
        title: `How's it going?`,
        message: `${firstName ? `Hey ${firstName}` : 'Hey there'},

It's the team at **${brandName}**.

As a thank-you for giving us a try, we'd love to send you a code for a **premium upgrade**.

**Just reply to this email** and we'll get one over to you.

We read every reply and we're looking forward to hearing from you!`,
      },
    },
  };
}

/** How it is going, 5 days in. */
function checkup({ omega, user }) {
  const brandName = omega.config.brand.name;
  const firstName = firstNameOf(user);

  return {
    categories: ['account/checkup'],
    subject: `How is your experience with ${brandName}?`,
    sendAt: moment.utc().add(5, 'days').unix(),
    data: {
      email: {
        preview: `Checking in from ${brandName} to see how things are going. Let us know if you have any questions or feedback!`,
      },
      content: {
        title: `How's everything going?`,
        message: `${firstName ? `Hey ${firstName}` : 'Hi there'},

It's the **${brandName}** team again. Just checking in to see how things are going for you.

Have you had a chance to explore all our features? Any questions or feedback for us?

We're always here to help, so don't hesitate to reach out. Just reply to this email and we'll get back to you as soon as possible.

Thank you for choosing **${brandName}**. Here's to new beginnings!`,
      },
    },
  };
}

/** Ask for feedback, 10 days in. */
function feedback({ user }) {
  return {
    categories: ['engagement/feedback'],
    subject: `${firstNameOf(user) || 'You'} + feedback = Amazon gift card 🎁`,
    template: 'feedback',
    sendAt: moment.utc().add(10, 'days').unix(),
  };
}

const MAILS = [
  mailPart('welcome', welcome),
  mailPart('discountNudge', discountNudge),
  mailPart('checkup', checkup),
  mailPart('feedback', feedback),
];

module.exports = { MAILS };
