/**
 * Google's own service accounts a Cloud Functions deploy leans on: the App
 * Engine default account (the deploy's preflight checks it), the compute default
 * account (it builds the functions and carries their events), Pub/Sub's and Eventarc's.
 * Named here once, with the list a deploy acts as, so the manage walk that grants
 * the roles and the deploy that checks them can never read two lists.
 */

// The role that makes `iam.serviceAccounts.actAs` true. It counts only ON an account's own
// policy, never on the project's.
const ACT_AS_ROLE = 'roles/iam.serviceAccountUser';

/**
 * The App Engine default service account, named by project ID.
 *
 * @param {string} projectId - The brand's cloud project.
 * @returns {string} The account email.
 */
function appEngineDefaultAccount(projectId) {
  return `${projectId}@appspot.gserviceaccount.com`;
}

/**
 * The compute default service account, named by project NUMBER.
 *
 * @param {string|number} projectNumber - The project's number.
 * @returns {string} The account email.
 */
function computeDefaultAccount(projectNumber) {
  return `${projectNumber}-compute@developer.gserviceaccount.com`;
}

/**
 * Pub/Sub's own account in the project, named by project NUMBER. Google makes it
 * when it is first needed, or when it is asked to (generateServiceIdentity).
 *
 * @param {string|number} projectNumber - The project's number.
 * @returns {string} The account email.
 */
function pubsubServiceAgent(projectNumber) {
  return `service-${projectNumber}@gcp-sa-pubsub.iam.gserviceaccount.com`;
}

/**
 * Eventarc's own account in the project, which makes the triggers that carry events to
 * the functions. Google makes it as it makes Pub/Sub's, and gives it no role by itself.
 *
 * @param {string|number} projectNumber - The project's number.
 * @returns {string} The account email.
 */
function eventarcServiceAgent(projectNumber) {
  return `service-${projectNumber}@gcp-sa-eventarc.iam.gserviceaccount.com`;
}

/**
 * The accounts a functions deploy acts as, each of which has to carry ACT_AS_ROLE for the
 * deploy account: App Engine's, the compute one, and the deploy account itself, which the
 * functions run as.
 *
 * @param {object} options
 * @param {string} options.projectId - The brand's cloud project.
 * @param {string|number} options.projectNumber - The project's number.
 * @param {string} options.deployAccount - The email of the account that deploys.
 * @returns {Array<{ account: string, optional: boolean }>} `optional`: a project need not have it, and
 *   the Firebase CLI passes over it too
 */
function deployActsAs({ projectId, projectNumber, deployAccount }) {
  return [
    { account: appEngineDefaultAccount(projectId), optional: true },
    { account: computeDefaultAccount(projectNumber), optional: false },
    { account: deployAccount, optional: false },
  ];
}

module.exports = { ACT_AS_ROLE, computeDefaultAccount, pubsubServiceAgent, eventarcServiceAgent, deployActsAs };
