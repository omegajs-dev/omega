/**
 * Chargebee portal provider
 * Creates a Chargebee Self-Serve Portal session for the customer.
 *
 * The portal session provides an access_url that expires after 1 hour.
 * Once accessed, the session remains valid until the user logs out.
 */
const { instanceEnv } = require('../../../../libraries/env.js');
const ChargebeeLib = require('../../../../libraries/payment/providers/chargebee.js');

module.exports = {
  /**
   * Create a Chargebee Portal session
   *
   * @param {object} options
   * @param {string} options.uid - User's UID
   * @param {string} options.email - User's email
   * @param {string|null} options.returnUrl - URL to redirect after logout
   * @param {object} options.ctx - Assistant instance for logging
   * @returns {object} { url }
   */
  async createPortalSession({ uid, email, returnUrl, ctx }) {
    const env = instanceEnv(ctx.omega);

    // Chargebee portal sessions require a customer ID.
    // The customer_id in Chargebee is set during subscription checkout.
    // We look up the subscription to find the Chargebee customer_id.
    const admin = ctx.omega.firebase.admin;
    const userDoc = await admin.firestore().doc(`users/${uid}`).get();
    const { resourceId, orderId } = userDoc.data()?.subscription?.payment || {};
    // A plan given by hand after one that ended names no subscription, and the order still does
    const order = !resourceId && orderId ? await admin.firestore().doc(`payments-orders/${orderId}`).get() : null;
    const subscriptionId = resourceId || order?.data()?.unified?.payment?.resourceId;

    if (!subscriptionId) {
      throw new Error('No active subscription found for portal access');
    }

    // Fetch the subscription to get the customer_id
    const subResult = await ChargebeeLib.request(`/subscriptions/${subscriptionId}`, { env });
    const customerId = subResult.subscription?.customer_id;

    if (!customerId) {
      throw new Error('Could not resolve Chargebee customer ID');
    }

    // Create portal session
    const params = {
      customer: { id: customerId },
    };

    if (returnUrl) {
      params.redirect_url = returnUrl;
    }

    const result = await ChargebeeLib.request('/portal_sessions', {
      env,
      method: 'POST',
      body: params,
    });

    const portalSession = result.portal_session;

    // Never its link: whoever holds it is let in
    ctx.log(`Chargebee portal session created: uid=${uid}, customerId=${customerId}`);

    return { url: portalSession.access_url };
  },
};
