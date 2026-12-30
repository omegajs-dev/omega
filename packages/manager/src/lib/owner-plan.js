/**
 * The whole `user` step of the operator-product services (forms, chat, email): the
 * account that owns the brand's document on the product has the configured plan, as an
 * internal comp.
 *
 * Only the leaves of the subscription are compared and written, so the ones the product's own
 * backend keeps (the trial, the dates) survive. A cancellation of the plan before it is never
 * left pending, or the given plan would read as ending. A missing user document is made.
 */
const chalk = require('chalk').default;

const { givenPlan } = require('@omega.js/account/subscription');
const { ensureDoc } = require('./ensure-doc.js');

const SUBSCRIPTION_FIELD_PATHS = [
  'subscription.product.id',
  'subscription.product.name',
  'subscription.status',
  'subscription.cancellation.pending',
  'subscription.payment.provider',
  'subscription.payment.frequency',
  'subscription.payment.unitAmount',
  'subscription.payment.resourceId',
  'subscription.payment.orderId',
];

/**
 * Set the plan of the account that owns a document.
 *
 * @param {object} context - Handler context: `db`, the FirestoreREST client of the product
 * @param {object} spec
 * @param {string} spec.docPath - The owned document, whose `owner` is the account's uid
 * @param {string} spec.label - That document in the step's words, e.g. `form abc123`
 * @param {{ id: string, name: string }} spec.plan - The plan to grant
 * @param {string} spec.planPath - Its config path, named when no plan is configured
 * @returns {Promise<{ status: string, error: string }|undefined>} The step's failure, or nothing
 */
async function ensureOwnerPlan(context, { docPath, plan, planPath, label }) {
  const fail = (error) => {
    console.log(`      ${chalk.red('✗')} ${error}`);
    return { status: 'error', error };
  };

  if (!plan?.id) return fail(`no ${planPath}.id configured`);

  const owned = await context.db.getDoc(docPath);
  if (!owned) return fail(`${label} not found`);
  if (!owned.owner) return fail(`${label} has no owner`);

  return ensureDoc(context, {
    path: `users/${owned.owner}`,
    label: `the plan of user ${owned.owner} (${plan.name}, internal)`,
    // The shape of @omega.js/backend's user schema
    desired: {
      subscription: {
        ...givenPlan(plan),
        cancellation: { pending: false },
        payment: {
          provider: 'internal',
          frequency: 'annually',
          unitAmount: 0,
          resourceId: null,
          orderId: null,
        },
      },
    },
    fields: SUBSCRIPTION_FIELD_PATHS,
  });
}

module.exports = { ensureOwnerPlan };
