/**
 * Ensure required Google Cloud APIs are enabled + the compute service account
 * carries the roles Cloud Functions deploys need. Each missing API is one change,
 * and so is the grant.
 */
const chalk = require('chalk').default;
const { change, firstLine } = require('../../../lib/change.js');
const { withRoles } = require('../lib/iam-policy.js');
const { needsBlaze } = require('../lib/refusals.js');
const { computeDefaultAccount } = require('../lib/runtime-accounts.js');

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
  'artifactregistry.googleapis.com',
  'iap.googleapis.com', // OAuth consent screen
  'recaptchaenterprise.googleapis.com',
  'fcm.googleapis.com', // Firebase Cloud Messaging V1 API
];

// Roles the default compute service account needs for Cloud Functions deploys
const COMPUTE_ROLES = [
  'roles/storage.objectAdmin',
  'roles/cloudbuild.builds.builder',
  'roles/artifactregistry.writer',
];

module.exports = async function ensureServices(context) {
  await enableMissing(context);
  await grantComputeRoles(context);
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

/** Grant the default compute service account the roles a functions deploy needs. */
async function grantComputeRoles(context) {
  const { firebaseApi: api, projectId } = context;

  const account = computeDefaultAccount(await api.getProjectNumber(projectId));
  const policy = withRoles(await api.getIamPolicy(projectId), `serviceAccount:${account}`, COMPUTE_ROLES);
  if (!policy) return;

  await change(context, {
    what: 'grant the compute service account its deploy roles',
    write: () => api.setIamPolicy(projectId, policy),
    known: (error) => (/does not exist/.test(firstLine(error))
      ? `${account} is not in the project yet: Google makes it with the APIs of the paid Blaze plan`
      : undefined),
  });
}
