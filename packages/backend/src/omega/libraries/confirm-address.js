/**
 * Confirming an address: the one flow behind the welcome mail's button and the account
 * page's. The link is Firebase's own and leads back to the account page. omega never marks
 * an address confirmed itself: whoever registered it first would keep their password.
 */
const { getAuthUser } = require('./auth-user.js');

/**
 * The button that confirms an account's address.
 *
 * @param {object} options
 * @param {object} options.ctx - The Context to log through
 * @param {object} options.omega - The Omega instance
 * @param {object} options.authUser - The account's Auth record
 * @returns {Promise<{ text: string, url: string }|null>} null when the address is confirmed, or there is none
 */
async function confirmButton({ ctx, omega, authUser }) {
  if (!authUser.email || authUser.emailVerified) {
    return null;
  }

  const auth = omega.firebase.admin.auth();
  const settings = { url: `${omega.getWebsiteUrl()}/dashboard/account#security` };

  const url = await auth.generateEmailVerificationLink(authUser.email, settings).catch((error) => {
    // A project that does not list the website's host still confirms an address: only the way back is lost
    if (!`${error.code}`.endsWith('continue-uri')) {
      throw error;
    }

    ctx.warn(`The confirm link leads to no page, Firebase refused the account page: ${error.code}`);

    return auth.generateEmailVerificationLink(authUser.email);
  });

  return { text: 'Confirm your address', url };
}

/**
 * Send the confirm link to the account's own address, as the account page asks.
 *
 * @param {object} options - { ctx, omega, uid }
 * @returns {Promise<boolean>} Whether a mail was sent: never for a confirmed address
 */
async function mailConfirmLink({ ctx, omega, uid }) {
  const authUser = await getAuthUser(omega.firebase.admin, uid);
  const button = authUser && await confirmButton({ ctx, omega, authUser });

  if (!button) {
    return false;
  }

  const brandName = omega.config.brand.name;

  await ctx.email.send({
    // The account at the very address the link confirms: to an address alone the mail's record
    // would be nobody's, and stay behind when the account is deleted
    to: { auth: { uid, email: authUser.email } },
    sender: 'account',
    categories: ['account/confirm-address'],
    subject: `Confirm your ${brandName} address`,
    template: 'card',
    copy: false,
    data: {
      email: {
        preview: `Confirm that this address belongs to your ${brandName} account.`,
      },
      content: {
        title: 'Confirm your address',
        message: `Press the button to confirm that this address belongs to your **${brandName}** account.

If you did not ask for this, you can ignore this email.`,
        button,
      },
    },
  });

  return true;
}

module.exports = { confirmButton, mailConfirmLink };
