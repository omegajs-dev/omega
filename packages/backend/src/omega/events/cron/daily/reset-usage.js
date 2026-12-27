/**
 * Reset usage cron job
 *
 * Runs daily at midnight UTC and handles different reset schedules:
 * - Local storage: cleared every day
 * - Unauthenticated usage collection: deleted every day
 * - Authenticated user daily counters: reset every day
 * - Authenticated user monthly counters: reset on the 1st of each month
 * - Mirror records (`usage.mirror` in the catalog): their feature's counters, with the accounts
 * - Per-user overrides (`usage.overrides`): never touched, since an admin granted
 *   those credits and a reset is not a revoke
 */

import { FieldPath } from 'firebase-admin/firestore';
import { isPlainObject } from '@omega.js/config/merge';
// The features contract, shared with the gate, through the backend's one account door
import account from '../../../helpers/account.js';

const { isCountedFeature, featureMirrors } = account;

// Where the accounts live
const ACCOUNTS = 'users';

// The key under `usage` that is NOT a counter: a map of admin-granted limits.
// Named rather than shape-tested, because a brand feature could legitimately be
// called anything and the shape test below is what protects the rest.
const OVERRIDES_KEY = 'overrides';

// The framework's own anti-abuse counters, which sit on a USER doc with no catalog
// entry. Only ids that reach a user document belong here: an anonymous-keyed one
// (signups, the public subscribe lane) lives in the `usage` collection this cron
// deletes wholesale.
const FRAMEWORK_COUNTERS = ['email-preferences', 'confirm-address'];

/**
 * Is this value a usage COUNTER block rather than something else stored beside
 * one? The shape is what answers: the counters `consume()` writes.
 * @param {*} value - a value under the user doc's `usage` key
 * @returns {boolean}
 */
function isCounterBlock(value) {
  return isPlainObject(value)
    && (typeof value.daily === 'number' || typeof value.monthly === 'number');
}

export default async ({ ctx, omega, context }) => {
  const storage = omega.storage({ name: 'usage', temporary: true, clear: false, log: false });

  ctx.log('Starting...');

  // Clear local storage (daily)
  clearLocal(ctx, storage);

  // Clear unauthenticated usage collection (daily)
  await clearUnauthenticatedUsage(ctx, omega);

  const catalog = omega.config.features || {};
  const counted = Object.keys(catalog).filter((id) => isCountedFeature(catalog[id]));

  // Reset authenticated user counters (daily + monthly on 1st)
  await resetAuthenticated({
    ctx,
    omega,
    collection: ACCOUNTS,
    features: [...counted, ...FRAMEWORK_COUNTERS.filter((id) => !catalog[id])],
  });

  // Reset each kind of record a feature mirrors to: consume() only ever adds to one
  const kinds = new Set(counted.flatMap((id) => featureMirrors(catalog[id])));

  for (const kind of kinds) {
    await resetAuthenticated({
      ctx,
      omega,
      collection: kind,
      features: counted.filter((id) => featureMirrors(catalog[id]).includes(kind)),
    });
  }
};

function clearLocal(ctx, storage) {
  ctx.log('local: Clearing...');
  storage.setState({}).write();
  ctx.log('local: Completed!');
}

async function clearUnauthenticatedUsage(ctx, omega) {
  const admin = omega.firebase.admin;

  ctx.log('unauthenticated: Deleting usage collection...');

  await admin.firestore().recursiveDelete(admin.firestore().collection('usage'))
  .then(() => {
    ctx.log('unauthenticated: Completed!');
  })
  .catch((e) => {
    ctx.report(`Error deleting usage collection: ${e}`, { code: 500 });
  });
}

/**
 * Clear the counters of one collection's records: the day's, and on the 1st the month's.
 * An account loses every counter it carries. A mirror record loses `features` alone, since
 * a brand may keep numbers of its own beside them.
 * @param {object} options - { ctx, omega }
 * @param {string} options.collection - The accounts, or a kind of record the catalog mirrors to
 * @param {string[]} options.features - The counters a record is FOUND by: a query names its field
 */
async function resetAuthenticated({ ctx, omega, collection, features }) {
  const periods = new Date().getUTCDate() === 1 ? ['daily', 'monthly'] : ['daily'];

  // On an account, never test for catalog membership: the framework's own gates are not in it,
  // and one never reset refuses a user for good. The overrides are LIMITS, not counts.
  const isCleared = (key) => collection === ACCOUNTS ? key !== OVERRIDES_KEY : features.includes(key);

  ctx.log(`authenticated: Resetting ${periods.join(' + ')} of ${collection} for features`, features);

  // The counters to clear of every record, by its id: each is written once, however many found it
  const found = new Map();

  for (const feature of features) {
    for (const period of periods) {
      await omega.utilities.iterateCollection(async ({ docs }) => {
        docs.forEach((doc) => {
          const { usage } = doc.data();
          const counters = Object.keys(usage).filter((key) => isCleared(key) && isCounterBlock(usage[key]));

          found.set(doc.id, { ref: doc.ref, counters });
        });
      }, {
        collection,
        where: [
          { field: new FieldPath('usage', feature, period), operator: '>', value: 0 },
        ],
        batchSize: 5000,
        log: false,
      })
      .catch(e => {
        ctx.report(`Error querying ${collection} by ${feature}.${period}: ${e}`, { code: 500 });
      });
    }
  }

  ctx.log(`authenticated: Found ${found.size} ${collection} to reset`);

  for (const { ref, counters } of found.values()) {
    // Each number by its own path: a use or a credit that landed since the read stays
    const zeros = counters.flatMap((key) => periods.flatMap((period) => [new FieldPath('usage', key, period), 0]));

    await ref.update(...zeros)
    .then(() => {
      ctx.log(`authenticated: Reset ${ref.path}`);
    })
    .catch(e => {
      ctx.report(`Error resetting ${ref.path}: ${e}`, { code: 500 });
    });
  }

  ctx.log(`authenticated: Completed ${collection}!`);
}
