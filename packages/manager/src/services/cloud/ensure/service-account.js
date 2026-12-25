/**
 * Ensure the Firebase Admin SDK service account exists with the roles
 * @omega.js/backend needs, and its key is downloaded.
 *
 * Google shows a service account key ONCE, at creation: it can't be downloaded
 * again. Its ONE home is the gitignored path `SERVICE_ACCOUNT_REL` names, which
 * the backend's stage step carries into dist/; no target keeps a copy.
 */
const { join } = require('node:path');
const chalk = require('chalk').default;
const jetpack = require('fs-jetpack');
const { SERVICE_ACCOUNT_REL } = require('@omega.js/devkit/service-account');
const { change, firstLine } = require('../../../lib/change.js');
const { withRoles } = require('../lib/iam-policy.js');
const { alreadyThere } = require('../lib/refusals.js');
const { appEngineDefaultAccount, computeDefaultAccount } = require('../lib/runtime-accounts.js');
const { writeJson } = require('@omega.js/devkit/write-json');

const REQUIRED_ROLES = [
  'roles/firebase.admin',
  'roles/firebaseauth.admin',
  'roles/datastore.owner',
  'roles/serviceusage.serviceUsageConsumer',
  // A scheduled function's deploy upserts its Cloud Scheduler job, which firebase.admin does not cover.
  'roles/cloudscheduler.admin',
];

// The deploy role, granted ON the runtime accounts a functions deploy
// acts as, never on the project policy, where it would count for nothing.
const ACT_AS_ROLE = 'roles/iam.serviceAccountUser';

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
 * Grant `roles/iam.serviceAccountUser` on the two default runtime accounts a
 * functions deploy acts as: App Engine's (gen 1) and compute's (gen 2). A RUNNER
 * deploys as this key and stops without it, while a laptop's Owner login hides
 * the gap, so a missing grant is LOUD and prints the by-hand command.
 * @param {object} context - Handler context
 * @param {string} serviceAccountEmail - The deploy account being granted.
 * @returns {Promise<{ status: string, reason: string }|undefined>} A warned
 *   marker for an account Google has not made, or nothing: a grant answers for itself.
 */
async function ensureActAs(context, serviceAccountEmail) {
  const { firebaseApi: api, projectId } = context;
  const member = `serviceAccount:${serviceAccountEmail}`;

  const notMade = [];
  let held = 0;
  const accounts = [appEngineDefaultAccount(projectId), computeDefaultAccount(await api.getProjectNumber(projectId))];
  for (const account of accounts) {
    const byHand = `Grant it by hand: ${chalk.cyan(`gcloud iam service-accounts add-iam-policy-binding ${account} --project ${projectId} --member="${member}" --role="${ACT_AS_ROLE}"`)}`;

    let current;
    try {
      current = await api.getServiceAccountIamPolicy(projectId, account);
    } catch (error) {
      if (error.status !== 'NOT_FOUND' && error.status !== 404) throw error;
      console.log(`      ${chalk.yellow('⚠')} Google has not made ${account} in the project yet: rerun once it has, to grant the deploy role`);
      notMade.push(account);
      continue;
    }

    const policy = withRoles(current, member, [ACT_AS_ROLE]);
    if (!policy) {
      held += 1;
      continue;
    }

    await change(context, {
      what: `grant ${ACT_AS_ROLE} on ${account}`,
      write: () => api.setServiceAccountIamPolicy(projectId, account, policy),
      help: byHand,
    });
  }

  if (held === accounts.length) {
    console.log(`      ${chalk.green('✓')} Deploy role verified`);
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
  const sourceKeyPath = join(brandRoot, SERVICE_ACCOUNT_REL);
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
  const notMade = await ensureActAs(context, email);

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
      console.log(`      ${chalk.green('✓')} Saved key to ${chalk.cyan('.omega/secrets/')}`);
    }
  }

  return { ...notMade, ...(stands ? { state: { serviceAccount: { email } } } : {}) };
};
