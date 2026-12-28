/**
 * Reset usage cron job
 *
 * Runs daily at midnight UTC. An account's limit never waits for it, since @omega.js/account's
 * features module reads an old count as 0. A visitor's typed limit does: the wipe makes it daily.
 * - Local storage: cleared every day
 * - Unauthenticated usage collection: deleted every day, all but everybody's count of the new day
 * - Authenticated user daily counters: reset every day, monthly ones on the 1st
 * - Mirror records (`usage.mirror` in the catalog): their feature's counters, with the accounts
 * - Per-user overrides (`usage.overrides`): never touched, since an admin granted
 *   those credits and a reset is not a revoke
 */

import { FieldPath } from 'firebase-admin/firestore';
import { isPlainObject } from '@omega.js/config/merge';
// The features contract, shared with the gate, through the backend's one account door
import account from '../../../helpers/account.js';
import Usage from '../../../services/usage.js';

const { OVERRIDES_KEY, isCountedFeature, featureMirrors, isOfPeriod } = account;

// Where the accounts live
const ACCOUNTS = 'users';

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
  await resetAuthenticated({ ctx, omega, collection: ACCOUNTS, features: counted });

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
  const firestore = omega.firebase.admin.firestore();
  const writer = firestore.bulkWriter();

  // It began at midnight, and this runs some moments later
  const today = Usage.signedOutKey(new Date());

  ctx.log('unauthenticated: Deleting usage collection...');

  await firestore.collection('usage').listDocuments()
  .then((refs) => refs.filter(({ id }) => id !== today).map((ref) => writer.delete(ref)))
  .then((deleted) => Promise.all([writer.close(), ...deleted]))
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
 * a brand may keep numbers of its own beside them. A counter used since midnight stays.
 * @param {object} options - { ctx, omega }
 * @param {string} options.collection - The accounts, or a kind of record the catalog mirrors to
 * @param {string[]} options.features - The counters a record is FOUND by: a query names its field
 */
async function resetAuthenticated({ ctx, omega, collection, features }) {
  const now = new Date();
  const periods = now.getUTCDate() === 1 ? ['daily', 'monthly'] : ['daily'];

  // On an account, never test for catalog membership: a counter with a limit typed in code is
  // not in it. The overrides are LIMITS, not counts.
  const isCleared = (key) => collection === ACCOUNTS ? key !== OVERRIDES_KEY : features.includes(key);

  // Its numbers are the new day's, and on the 1st the new month's, which began with it.
  // One with no date is cleared too, since nothing tells of when it is
  const isOfNewDay = (counter) => isOfPeriod(counter, 'day', now);

  ctx.log(`authenticated: Resetting ${periods.join(' + ')} of ${collection} for features`, features);

  // The counters to clear of every record, by its id: each is written once, however many found it
  const found = new Map();

  for (const feature of features) {
    for (const period of periods) {
      await omega.utilities.iterateCollection(async ({ docs }) => {
        docs.forEach((doc) => {
          const { usage } = doc.data();
          const counters = Object.keys(usage)
            .filter((key) => isCleared(key) && isCounterBlock(usage[key]) && !isOfNewDay(usage[key]));

          // The newest read of a record decides: with every count of the new day, nothing is cleared
          if (counters.length) {
            found.set(doc.id, { ref: doc.ref, counters });
          } else {
            found.delete(doc.id);
          }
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
