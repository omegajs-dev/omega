/**
 * Ensure the project holds what a functions deploy finds there: the required Google Cloud
 * APIs, the roles of Google's compute, Pub/Sub and Eventarc accounts, and the store of the
 * functions' images with the rule that clears the old ones. Each missing API is one change,
 * and so are the grant and the store.
 */
const chalk = require('chalk').default;
const { computeDefaultAccount, pubsubServiceAgent, eventarcServiceAgent } = require('@omega.js/config/runtime-accounts');
const { IMAGE_STORE, hasImageRule } = require('@omega.js/config/image-store');
const { change } = require('../../../lib/change.js');
const { finishWith } = require('../../../lib/run-gates.js');
const { writeWhenReady, GOOGLE_LIMIT_MS } = require('../../../lib/write-when-ready.js');
const { withRoles } = require('../lib/iam-policy.js');
const { needsBlaze, missingAccount, changedMeanwhile } = require('../lib/refusals.js');

const COMPUTE_API = 'compute.googleapis.com';
const EVENTARC_API = 'eventarc.googleapis.com';
const PUBSUB_API = 'pubsub.googleapis.com';
const IMAGES_API = 'artifactregistry.googleapis.com';

const REQUIRED_SERVICES = [
  'serviceusage.googleapis.com', // Must be first: the Firebase CLI's pre-flight checks require it
  'firebase.googleapis.com',
  'firestore.googleapis.com',
  'firebasestorage.googleapis.com',
  'firebasehosting.googleapis.com',
  'firebasedatabase.googleapis.com',
  'identitytoolkit.googleapis.com',
  COMPUTE_API, // Google makes the compute account with it
  'cloudbilling.googleapis.com', // A functions deploy asks it for the project's plan
  'firebaseextensions.googleapis.com', // And this one for the project's extensions
  'cloudfunctions.googleapis.com',
  'cloudbuild.googleapis.com',
  'run.googleapis.com',
  EVENTARC_API, // Carries the functions' events
  PUBSUB_API, // Eventarc's carrier
  'cloudscheduler.googleapis.com', // The scheduled functions
  'iamcredentials.googleapis.com', // Signs the sign-in tokens, and the Firebase CLI never turns it on
  IMAGES_API, // Holds the images of the functions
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

// Google's own accounts get no role by themselves when they are asked for. The first of
// Pub/Sub's the Firebase CLI asks for too
const PUBSUB_ROLES = ['roles/iam.serviceAccountTokenCreator', 'roles/pubsub.serviceAgent'];
const EVENTARC_ROLES = ['roles/eventarc.serviceAgent'];

module.exports = async function ensureServices(context) {
  const enabled = await enableMissing(context);
  // Google refuses some on the free plan. A dry run speaks for the real one, which turns them on
  const isOn = (service) => enabled.has(service) || Boolean(context.options?.dryRun);
  const { computeIsLate } = await grantDeployRoles(context, isOn);

  if (isOn(IMAGES_API)) {
    await ensureImageStore(context);
  } else {
    console.log(`      ${chalk.dim(`⊘ The image store ${IMAGE_STORE} waits: ${IMAGES_API} is off`)}`);
  }

  return { state: { computeIsOn: isOn(COMPUTE_API), computeIsLate } };
};

/**
 * Enable each required API the project lacks.
 *
 * @param {object} context - Handler context
 * @returns {Promise<Set<string>>} The APIs that are on now
 */
async function enableMissing(context) {
  const { firebaseApi: api, projectId } = context;

  const enabled = new Set(await api.listEnabledServices(projectId));
  const missing = REQUIRED_SERVICES.filter((service) => !enabled.has(service));

  if (missing.length === 0) {
    console.log(`      ${chalk.green('✓')} All ${chalk.bold(REQUIRED_SERVICES.length)} required APIs enabled`);
  }

  // One call enables them all, and Google refuses the whole list over one API: each is
  // then asked for alone, so only the refused one is named
  let together;
  for (const service of missing) {
    const made = await change(context, {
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
    if (made) enabled.add(service);
  }

  return enabled;
}

/**
 * Grant Google's compute, Pub/Sub and Eventarc accounts the roles a functions deploy needs, in
 * one write of the policy. Google refuses a role for an account that is not there: it makes two
 * of them when asked and the third with the compute API, each some minutes later, so the write
 * waits for them. The paid plan alone has Eventarc's API and the compute one: while the first is
 * off its account is not asked for, and while the second is off nobody waits for its account.
 *
 * @param {object} context - Handler context
 * @param {function(string): boolean} isOn - Whether an API is on
 * @returns {Promise<{ computeIsLate: boolean }>} Whether the compute account did not show in time,
 *   so a later step does not wait for it again
 */
async function grantDeployRoles(context, isOn) {
  const { firebaseApi: api, projectId, options } = context;
  const computeIsOn = isOn(COMPUTE_API);

  const projectNumber = await api.getProjectNumber(projectId);
  const compute = computeDefaultAccount(projectNumber);
  const rights = [
    { account: compute, roles: COMPUTE_ROLES },
    { account: pubsubServiceAgent(projectNumber), roles: PUBSUB_ROLES, service: PUBSUB_API },
    { account: eventarcServiceAgent(projectNumber), roles: EVENTARC_ROLES, service: EVENTARC_API },
  ].filter(({ service }) => !service || isOn(service));
  const grant = (policy, { account, roles }) => withRoles(policy, `serviceAccount:${account}`, roles);

  const held = await api.getIamPolicy(projectId);
  const lacking = rights.filter((right) => grant(held, right));
  if (lacking.length === 0) return { computeIsLate: false };

  let absent;
  await change(context, {
    what: 'grant the compute, Pub/Sub and Eventarc service accounts their deploy roles',
    write: async () => {
      for (const { service } of lacking.filter((right) => right.service)) {
        await api.generateServiceIdentity(projectId, service);
      }

      // The policy is read at each try: Google writes roles of its own in it while it sets
      // the project up, and refuses one that is older than those
      return writeWhenReady(async () => {
        const policy = await api.getIamPolicy(projectId);
        return api.setIamPolicy(projectId, lacking.reduce((current, right) => grant(current, right) || current, policy));
      }, {
        options,
        waits: (error) => changedMeanwhile(error)
          || (Boolean(missingAccount(error)) && (computeIsOn || missingAccount(error) !== compute)),
        message: 'Waiting for Google to take the roles of its own accounts in the project',
        limitMs: GOOGLE_LIMIT_MS,
      });
    },
    known: (error) => {
      absent = missingAccount(error);
      if (!absent) return needsBlaze(error);

      return `${absent} is not in the project yet${absent === compute && !computeIsOn
        ? ': Google makes it with the APIs of the paid Blaze plan'
        : `; ${finishWith('cloud')}`}`;
    },
  });

  return { computeIsLate: absent === compute };
}

/** Make the store of the functions' images with its rule, or put the rule on a store that has none. */
async function ensureImageStore(context) {
  const { firebaseApi: api, projectId } = context;

  const store = await api.getImageStore(projectId);
  if (store && hasImageRule(store)) {
    console.log(`      ${chalk.green('✓')} The image store ${IMAGE_STORE} has its rule`);
    return;
  }

  await change(context, {
    what: store
      ? `have the image store ${IMAGE_STORE} clear images older than a day`
      : `make the image store ${IMAGE_STORE}, which clears images older than a day`,
    write: () => (store ? api.setImageRule(projectId) : api.createImageStore(projectId)),
    known: needsBlaze,
  });
}

module.exports.REQUIRED_SERVICES = REQUIRED_SERVICES;
