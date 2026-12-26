/**
 * Ensure required Google Cloud APIs are enabled + the compute and Pub/Sub accounts
 * carry the roles Cloud Functions deploys need. Each missing API is one change,
 * and so is the grant.
 */
const chalk = require('chalk').default;
const { computeDefaultAccount, pubsubServiceAgent } = require('@omega.js/config/runtime-accounts');
const { change, firstLine } = require('../../../lib/change.js');
const { withRoles } = require('../lib/iam-policy.js');
const { needsBlaze } = require('../lib/refusals.js');

const PUBSUB_API = 'pubsub.googleapis.com';

const REQUIRED_SERVICES = [
  'serviceusage.googleapis.com', // Must be first: the Firebase CLI's pre-flight checks require it
  'firebase.googleapis.com',
  'firestore.googleapis.com',
  'firebasestorage.googleapis.com',
  'firebasehosting.googleapis.com',
  'firebasedatabase.googleapis.com',
  'identitytoolkit.googleapis.com',
  'cloudfunctions.googleapis.com',
  'cloudbuild.googleapis.com',
  'run.googleapis.com',
  'eventarc.googleapis.com', // Carries the functions' events
  PUBSUB_API, // Eventarc's carrier
  'cloudscheduler.googleapis.com', // The scheduled functions
  'iamcredentials.googleapis.com', // Signs the sign-in tokens, and the Firebase CLI never turns it on
  'artifactregistry.googleapis.com',
  'iap.googleapis.com', // OAuth consent screen
  'recaptchaenterprise.googleapis.com',
  'fcm.googleapis.com', // Firebase Cloud Messaging V1 API
];

// Roles the default compute service account needs for Cloud Functions deploys. The last
// two the Firebase CLI asks for itself, whichever account the functions run as, and it
// stops when it may not grant them.
const COMPUTE_ROLES = [
  'roles/storage.objectAdmin',
  'roles/cloudbuild.builds.builder',
  'roles/artifactregistry.writer',
  'roles/run.invoker',
  'roles/eventarc.eventReceiver',
];

// The one it asks for on Pub/Sub's own account
const PUBSUB_ROLES = ['roles/iam.serviceAccountTokenCreator'];

module.exports = async function ensureServices(context) {
  await enableMissing(context);
  await grantDeployRoles(context);
};

/** Enable each required API the project lacks. */
async function enableMissing(context) {
  const { firebaseApi: api, projectId } = context;

  const enabledServices = await api.listEnabledServices(projectId);
  const missing = REQUIRED_SERVICES.filter((s) => !enabledServices.includes(s));

  if (missing.length === 0) {
    console.log(`      ${chalk.green('✓')} All ${chalk.bold(REQUIRED_SERVICES.length)} required APIs enabled`);
    return;
  }

  // One call enables them all, and Google refuses the whole list over one API: each is
  // then asked for alone, so only the refused one is named
  let together;
  for (const service of missing) {
    await change(context, {
      what: `enable ${service}`,
      write: async () => {
        together ??= api.enableServices(projectId, missing).then(() => true, () => {
          console.log(`      ${chalk.dim('→')} Google refused the list as one: asking for each API alone`);
          return false;
        });
        if (!await together) await api.enableService(projectId, service);
      },
      known: needsBlaze,
    });
  }
}

/** Grant Google's compute and Pub/Sub accounts the roles a functions deploy needs, in one write of the policy. */
async function grantDeployRoles(context) {
  const { firebaseApi: api, projectId } = context;

  const projectNumber = await api.getProjectNumber(projectId);
  const compute = computeDefaultAccount(projectNumber);
  const held = await api.getIamPolicy(projectId);
  const withCompute = withRoles(held, `serviceAccount:${compute}`, COMPUTE_ROLES);
  const withPubsub = withRoles(withCompute || held, `serviceAccount:${pubsubServiceAgent(projectNumber)}`, PUBSUB_ROLES);
  if (!withCompute && !withPubsub) return;

  await change(context, {
    what: 'grant the compute and Pub/Sub service accounts their deploy roles',
    write: async () => {
      // Google refuses a role for an account that is not there, and makes this one when asked
      if (withPubsub) await api.generateServiceIdentity(projectId, PUBSUB_API);
      return api.setIamPolicy(projectId, withPubsub || withCompute);
    },
    known: (error) => {
      const [, account] = firstLine(error).match(/([\w.-]+@[\w.-]+)\S* does not exist/) || [];
      if (!account) return needsBlaze(error);

      return `${account} is not in the project yet: ${account === compute
        ? 'Google makes it with the APIs of the paid Blaze plan'
        : 'Google can take a few minutes to make it, so run this again'}`;
    },
  });
}
