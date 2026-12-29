/**
 * GET /marketing/contacts - Whether an address is on this brand's mailing lists
 * Admin-only. Asks each mail service that is on, and reads what the account behind the
 * address said to marketing mail. A service that does not answer is a 503, never "not listed"
 */
import { requireAdmin } from '../../../helpers/guards.js';
import { lookUp, accountByEmail } from '../../../libraries/look-up.js';

export default async ({ ctx, omega, user, data }) => {
  requireAdmin(user);

  const email = data.email.trim().toLowerCase();

  // Validate email is provided
  if (!email) {
    return ctx.respond('Email is required', { code: 400 });
  }

  const account = await lookUp(() => accountByEmail(omega.firebase.admin, email));
  const uid = account?.id || null;

  // The lines from here on name the account behind the address, where there is one
  ctx = ctx.forUser(uid);

  const { campaigns, newsletter } = await lookUp(() => ctx.email.find(email, { uid }));

  if (!account && !campaigns?.listed && !newsletter?.listed) {
    return ctx.respond('Contact not found', { code: 404 });
  }

  return ctx.respond({
    success: true,
    contact: {
      email,
      uid,
      consent: account?.data().consent?.marketing?.status || null,
      campaigns,
      newsletter,
    },
  });
};
