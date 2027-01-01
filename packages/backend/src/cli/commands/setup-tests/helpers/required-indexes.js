/**
 * Required Firestore compound indexes for @omega.js/backend routes
 * The target checks add these to firestore.indexes.json, on `npx omega test` and `npx omega dev`
 */
const { COLLECTION: CART_COLLECTION } = require('@omega.js/client/modules/abandoned-cart.js');

module.exports = [
  // The newest data request of a person: read, downloaded, and waited for by a new one
  // Serves: .where('owner', '==', uid).orderBy('metadata.created.timestampUNIX', 'desc')
  {
    collectionGroup: 'data-requests',
    queryScope: 'COLLECTION',
    fields: [
      { fieldPath: 'owner', order: 'ASCENDING' },
      { fieldPath: 'metadata.created.timestampUNIX', order: 'DESCENDING' },
    ],
  },

  // POST /payments/intent — trial eligibility check
  // Query: .where('owner', '==', uid).where('type', '==', 'subscription')
  {
    collectionGroup: 'payments-orders',
    queryScope: 'COLLECTION',
    fields: [
      { fieldPath: 'owner', order: 'ASCENDING' },
      { fieldPath: 'type', order: 'ASCENDING' },
    ],
  },

  // POST /admin/notifications: send to filtered users
  // Query: .where('tags', 'array-contains-any', tags).where('owner', '==', owner)
  {
    collectionGroup: 'notifications',
    queryScope: 'COLLECTION',
    fields: [
      { fieldPath: 'tags', arrayConfig: 'CONTAINS' },
      { fieldPath: 'owner', order: 'ASCENDING' },
    ],
  },

  // Abandoned cart cron — find pending carts due for reminders
  // Query: .where('status', '==', 'pending').where('nextReminderAt', '<=', nowUNIX)
  {
    collectionGroup: CART_COLLECTION,
    queryScope: 'COLLECTION',
    fields: [
      { fieldPath: 'status', order: 'ASCENDING' },
      { fieldPath: 'nextReminderAt', order: 'ASCENDING' },
    ],
  },

  // Marketing campaigns cron — find pending campaigns ready to send
  // Query: .where('status', '==', 'pending').where('sendAt', '<=', now)
  {
    collectionGroup: 'marketing-campaigns',
    queryScope: 'COLLECTION',
    fields: [
      { fieldPath: 'status', order: 'ASCENDING' },
      { fieldPath: 'sendAt', order: 'ASCENDING' },
    ],
  },

  // Admin dashboard — active paid subscriber count
  // Serves: .where('subscription.status', '==', 'active').where('subscription.product.id', '!=', 'basic')
  {
    collectionGroup: 'users',
    queryScope: 'COLLECTION',
    fields: [
      { fieldPath: 'subscription.status', order: 'ASCENDING' },
      { fieldPath: 'subscription.product.id', order: 'ASCENDING' },
    ],
  },

  // Trial-lapse sweep cron: claimed trials that expired inside the sweep window
  // Query: .where('subscription.trial.claimed', '==', true).where('subscription.status', '==', 'active')
  //        .where('subscription.trial.expires.timestampUNIX', '>=', floor)
  //        .where('subscription.trial.expires.timestampUNIX', '<=', ceiling)
  {
    collectionGroup: 'users',
    queryScope: 'COLLECTION',
    fields: [
      { fieldPath: 'subscription.trial.claimed', order: 'ASCENDING' },
      { fieldPath: 'subscription.status', order: 'ASCENDING' },
      { fieldPath: 'subscription.trial.expires.timestampUNIX', order: 'ASCENDING' },
    ],
  },

  // GET /marketing/campaigns: list by type + sendAt range
  // Query: .where('type', '==', type).where('sendAt', '>=', start).where('sendAt', '<=', end)
  {
    collectionGroup: 'marketing-campaigns',
    queryScope: 'COLLECTION',
    fields: [
      { fieldPath: 'type', order: 'ASCENDING' },
      { fieldPath: 'sendAt', order: 'ASCENDING' },
    ],
  },

  // PayPal expiry cron — pending cancellations whose paid period has ended
  // Query: .where('subscription.payment.provider', '==', 'paypal')
  //        .where('subscription.cancellation.pending', '==', true)
  {
    collectionGroup: 'users',
    queryScope: 'COLLECTION',
    fields: [
      { fieldPath: 'subscription.payment.provider', order: 'ASCENDING' },
      { fieldPath: 'subscription.cancellation.pending', order: 'ASCENDING' },
    ],
  },
];
