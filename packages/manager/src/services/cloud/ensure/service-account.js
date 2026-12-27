/**
 * Ensure the Firebase Admin SDK service account exists with the roles
 * @omega.js/backend needs, and its key is downloaded.
 *
 * Google shows a service account key ONCE, at creation: it can't be downloaded
 * again. Its ONE home is the gitignored path its env schema row names, which the
 * backend's stage step carries into dist/; no target keeps a copy.
 */
const { relative } = require('node:path');
const chalk = require('chalk').default;
const jetpack = require('fs-jetpack');
const { heldFile } = require('@omega.js/config');
const { ACT_AS_ROLE, deployActsAs } = require('@omega.js/config/runtime-accounts');
const { change, firstLine } = require('../../../lib/change.js');
const { withRoles } = require('../lib/iam-policy.js');
const { alreadyThere } = require('../lib/refusals.js');
const { writeJson } = require('@omega.js/devkit/write-json');

const REQUIRED_ROLES = [
  'roles/firebase.admin',
  'roles/firebaseauth.admin',
  'roles/datastore.owner',
  // Every functions deploy asks Google for two of its service accounts, which only the admin role may.
  'roles/serviceusage.serviceUsageAdmin',
  // A scheduled function's deploy upserts its Cloud Scheduler job, which firebase.admin does not cover.
  'roles/cloudscheduler.admin',
  // Nor the topic of a brand's own Pub/Sub function, which its first deploy creates.
  'roles/pubsub.editor',
  // Nor the queue of its own task function, which each deploy reads, makes or updates, with who may add to it.
  'roles/cloudtasks.queueAdmin',
];

// Signs the custom sign-in tokens of `POST /user/token`, on the account that signs as itself.
const SIGN_TOKENS_ROLE = 'roles/iam.serviceAccountTokenCreator';

/**
 * Grant the account each of REQUIRED_ROLES it lacks on the project.
 *
 * @param {object} context - Handler context
 * @param {string} serviceAccountEmail - The account being granted
 */
async function ensureRoles(context, serviceAccountEmail) {
  const { firebaseApi: api, projectId } = context;

  const policy = withRoles(await api.getIamPolicy(projectId), `serviceAccount:${serviceAccountEmail}`, REQUIRED_ROLES);
  if (!policy) {
    console.log(`      ${chalk.green('✓')} IAM roles verified`);
    return;
  }

  await change(context, {
    what: 'grant the service account its missing IAM roles',
    write: () => api.setIamPolicy(projectId, policy),
  });
}

/**
 * Grant the deploy account its roles ON the accounts a functions deploy acts as: itself,
 * which the functions run as and sign tokens with, the compute account, and App Engine's
 * where the project has one, since the Firebase CLI checks it. A RUNNER deploys as this
 * key and stops without them, while a laptop's Owner login hides the gap, so a missing
 * grant is LOUD and prints the by-hand command.
 * @param {object} context - Handler context
 * @param {{ email: string, stands: boolean }} account - The deploy account, as resolveAccount answers it.
 * @returns {Promise<{ status: string, reason: string }|undefined>} A warned
 *   marker for an account Google has not made, or nothing: a grant answers for itself.
 */
async function ensureAccountRoles(context, { email, stands }) {
  const { firebaseApi: api, projectId } = context;
  const member = `serviceAccount:${email}`;
  const projectNumber = await api.getProjectNumber(projectId);

  const notMade = [];
  let lacking = false;
  for (const { account, optional } of deployActsAs({ projectId, projectNumber, deployAccount: email })) {
    const roles = account === email ? [ACT_AS_ROLE, SIGN_TOKENS_ROLE] : [ACT_AS_ROLE];
    const byHand = roles.map((role) => chalk.cyan(`gcloud iam service-accounts add-iam-policy-binding ${account} --project ${projectId} --member="${member}" --role="${role}"`));

    let current;
    try {
      // On a dry run the deploy account may not stand yet, so it holds nothing
      current = account === email && !stands ? {} : await api.getServiceAccountIamPolicy(projectId, account);
    } catch (error) {
      if (error.status !== 'NOT_FOUND' && error.status !== 404) throw error;
      if (optional) continue;
      console.log(`      ${chalk.yellow('⚠')} Google has not made ${account} in the project yet: rerun once it has, to grant the deploy role`);
      notMade.push(account);
      continue;
    }

    const policy = withRoles(current, member, roles);
    if (!policy) continue;

    lacking = true;
    await change(context, {
      what: `grant ${roles.join(' and ')} on ${account}`,
      write: () => api.setServiceAccountIamPolicy(projectId, account, policy),
      help: `Grant it by hand: ${byHand.join('\n        ')}`,
    });
  }

  if (!lacking && notMade.length === 0) {
    console.log(`      ${chalk.green('✓')} Deploy roles verified`);
  }
  if (notMade.length > 0) {
    return { status: 'warned', reason: `could not grant ${ACT_AS_ROLE} on ${notMade.join(' and ')}: not in the project yet` };
  }
}

/**
 * The account the key is of: the one Firebase made, else one made here.
 *
 * @param {object} context - Handler context
 * @returns {Promise<{ email: string, stands: boolean }|null>} Null when it was refused. A dry
 *   run answers the email it would make, of an account that does not stand yet
 */
async function resolveAccount(context) {
  const { firebaseApi: api, brandConfig, projectId, options = {} } = context;

  // Firebase Console creates these with random suffixes (firebase-adminsdk-abc12@…)
  const existing = (await api.listServiceAccounts(projectId)).find((a) => a.email.startsWith('firebase-adminsdk'));
  if (existing) {
    console.log(`      ${chalk.green('✓')} Service account exists`);
    return { email: existing.email, stands: true };
  }

  const email = `firebase-adminsdk@${projectId}.iam.gserviceaccount.com`;
  const made = await change(context, {
    what: `create the service account ${email}`,
    write: () => api.createServiceAccount(projectId, 'firebase-adminsdk', `Firebase Admin SDK Service Account for ${brandConfig.brand?.name || context.brandId}`),
    known: alreadyThere,
  });
  if (!made) return options.dryRun ? { email, stands: false } : null;

  // Eventual consistency: a new account is not grantable at once
  if (made.answer) await new Promise((resolve) => setTimeout(resolve, 2000));
  return { email, stands: true };
}

module.exports = async function ensureServiceAccount(context) {
  const { firebaseApi: api, brandRoot, projectId } = context;

  // The key's ONE home, the backend stage step reads it from here
  const { home: sourceKeyPath } = heldFile('OMEGA_SERVICE_ACCOUNT_JSON', { brandRoot });
  const existingKey = jetpack.read(sourceKeyPath, 'json');

  let account;
  if (existingKey) {
    console.log(`      ${chalk.green('✓')} Service account key exists`);
    account = { email: existingKey.client_email, stands: true };
  } else {
    account = await resolveAccount(context);
    if (!account) return;
  }

  const { email, stands } = account;
  await ensureRoles(context, email);
  const notMade = await ensureAccountRoles(context, account);

  // === Create + download a new key (up to 10 per account) ===
  if (!existingKey) {
    const made = await change(context, {
      what: 'create + download a service account key',
      write: () => api.createServiceAccountKey(projectId, email),
      known: (error) => (/not allowed|policy/.test(firstLine(error))
        ? 'the policy of the organization allows no service account keys'
        : undefined),
      help: `Download it by hand: ${chalk.cyan(`https://console.firebase.google.com/project/${projectId}/settings/serviceaccounts/adminsdk`)}`,
    });

    if (made) {
      writeJson(sourceKeyPath, made.answer);
      console.log(`      ${chalk.green('✓')} Saved key to ${chalk.cyan(relative(brandRoot, sourceKeyPath))}`);
    }
  }

  return { ...notMade, ...(stands ? { state: { serviceAccount: { email } } } : {}) };
};
