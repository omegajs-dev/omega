import { stamp } from '@omega.js/client/modules/stamp.js';

/**
 * GET /user/subscription - Get user subscription info
 * Returns subscription, expiry, trial, and payment status
 */
export default async ({ ctx, omega, user, data }) => {
  const admin = omega.firebase.admin;

  // Require authentication
  if (!user.authenticated) {
    return ctx.respond('Authentication required', { code: 401 });
  }

  // Get target UID
  const uid = data.uid;

  // Require admin to view other users' subscriptions
  if (uid !== user.auth.uid && !user.roles.admin) {
    return ctx.respond('Admin required', { code: 403 });
  }

  // The lines from here on name the account acted on, not an admin who acts on it
  ctx = ctx.forUser(uid);

  // Get user data
  let userData = user;

  if (uid !== user.auth.uid) {
    const doc = await admin.firestore().doc(`users/${uid}`).get();

    if (!doc.exists) {
      return ctx.respond('User not found', { code: 404 });
    }

    userData = doc.data();
  }

  // Build response
  const epoch = stamp(0);

  const result = {
    subscription: {
      product: {
        id: userData?.subscription?.product?.id || 'basic',
        name: userData?.subscription?.product?.name || 'Basic',
      },
      status: userData?.subscription?.status || 'active',
      expires: {
        timestamp: userData?.subscription?.expires?.timestamp || epoch.timestamp,
        timestampUNIX: userData?.subscription?.expires?.timestampUNIX || epoch.timestampUNIX,
      },
      trial: {
        claimed: userData?.subscription?.trial?.claimed ?? false,
        expires: {
          timestamp: userData?.subscription?.trial?.expires?.timestamp || epoch.timestamp,
          timestampUNIX: userData?.subscription?.trial?.expires?.timestampUNIX || epoch.timestampUNIX,
        },
      },
      cancellation: {
        pending: userData?.subscription?.cancellation?.pending ?? false,
        date: {
          timestamp: userData?.subscription?.cancellation?.date?.timestamp || epoch.timestamp,
          timestampUNIX: userData?.subscription?.cancellation?.date?.timestampUNIX || epoch.timestampUNIX,
        },
      },
      payment: {
        provider: userData?.subscription?.payment?.provider || null,
        frequency: userData?.subscription?.payment?.frequency || null,
        startDate: {
          timestamp: userData?.subscription?.payment?.startDate?.timestamp || epoch.timestamp,
          timestampUNIX: userData?.subscription?.payment?.startDate?.timestampUNIX || epoch.timestampUNIX,
        },
      },
    },
  };

  return ctx.respond(result);
};
