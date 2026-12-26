/**
 * deploy-roles: the precheck step that predicts the ONE permission a DISPATCHED
 * deploy needs and a laptop's Owner login hides. A functions deploy ACTS AS the
 * deploy account itself, which the functions run under, and as the two default
 * runtime accounts the CLI checks. `roles/iam.serviceAccountUser` counts only on
 * each account's OWN policy, never on the project's.
 *
 * It names a missing grant with the command that fixes it; the manage walk makes
 * the grant (docs/manager/cloud.md). Soft: a laptop with no `gcloud`, or no key
 * yet, reports that it could not check rather than inventing a finding.
 */
const jetpack = require('fs-jetpack');
const powertools = require('node-powertools');
const { loadConfig } = require('@omega.js/config');
const { ACT_AS_ROLE, deployActsAs } = require('@omega.js/config/runtime-accounts');
const { resolveServiceAccountPath } = require('./stage-functions');

/**
 * The by-hand grant, printed verbatim so it can be pasted.
 *
 * @param {string} account - The runtime account the grant is missing on.
 * @param {string} projectId - The brand's cloud project.
 * @param {string} member - The deploy identity, as an IAM member.
 * @returns {string} One `gcloud` command.
 */
function grantCommand(account, projectId, member) {
  return `gcloud iam service-accounts add-iam-policy-binding ${account} --project ${projectId} --member="${member}" --role="${ACT_AS_ROLE}"`;
}

/**
 * The account a target deploys with and its functions run as: the one its
 * service-account key names.
 *
 * @param {string} targetDir - The target root.
 * @returns {string|null} The account's email, null with no key.
 */
function deployAccount(targetDir) {
  const keyPath = resolveServiceAccountPath(targetDir);

  return keyPath ? jetpack.read(keyPath, 'json').client_email : null;
}

/**
 * One account's own policy.
 *
 * @param {string} account - The account's email.
 * @param {string} projectId - The brand's cloud project.
 * @param {object} env - The environment gcloud runs in.
 * @returns {Promise<{ account: string, policy: object }>}
 */
async function readPolicy(account, projectId, env) {
  const output = await powertools.execute(`gcloud iam service-accounts get-iam-policy ${account} --project ${projectId} --format=json`, { log: false, config: { env } });

  return { account, policy: JSON.parse(output) };
}

/**
 * Verify the deploy identity may act as itself and as the default runtime service accounts.
 *
 * @param {object} options
 * @param {string} options.targetDir - The target root.
 * @param {object} options.logger - `{ log, warn }`.
 * @param {object} [options.env] - The environment gcloud runs in and the config is resolved in (default: process.env).
 * @returns {Promise<void>} Resolves when verified, skipped or unverifiable.
 * @throws {Error} When a grant is genuinely missing, naming the fix.
 */
async function verifyDeployRoles({ targetDir, logger, env = process.env }) {
  const clientEmail = deployAccount(targetDir);

  if (!clientEmail) {
    logger.log('Skipping the deploy role check: no service-account key exists yet (the manage walk mints it)');
    return;
  }

  const projectId = loadConfig(targetDir, 'backend', { env }).config.cloud?.config?.projectId;

  if (!projectId) {
    logger.log('Skipping the deploy role check: the config names no cloud.config.projectId');
    return;
  }

  const member = `serviceAccount:${clientEmail}`;
  const policies = [];

  try {
    // The compute account is named by project NUMBER, which only the project
    // itself can answer for.
    const projectNumber = (await powertools.execute(`gcloud projects describe ${projectId} --format="value(projectNumber)"`, { log: false, config: { env } })).trim();

    for (const { account, optional } of deployActsAs({ projectId, projectNumber, deployAccount: clientEmail })) {
      const found = await readPolicy(account, projectId, env).catch((e) => {
        if (optional && /NOT_FOUND/.test(e.message)) return null;
        throw e;
      });

      if (found) policies.push(found);
    }
  } catch (e) {
    // No gcloud here, nobody authenticated, or the accounts do not exist yet:
    // all ordinary, none of them evidence of a missing grant.
    logger.warn(`Could not verify the deploy roles (gcloud: ${e.message})`);
    return;
  }

  const missing = policies
    .filter(({ policy }) => !(policy.bindings || []).some((binding) => binding.role === ACT_AS_ROLE && (binding.members || []).includes(member)))
    .map(({ account }) => account);

  if (!missing.length) {
    logger.log(`✓ Deploy roles verified: ${clientEmail} may act as itself and as the default service accounts`);
    return;
  }

  throw new Error([
    `${clientEmail} is missing ${ACT_AS_ROLE} on ${missing.join(' and ')}.`,
    'The runner deploys as that account, and a functions deploy acts as the account the functions run as and as the default service accounts, so without it the deploy fails at the functions step.',
    'Run `npx omega manage` at the brand root to grant it, or grant it by hand:',
    ...missing.map((account) => grantCommand(account, projectId, member)),
  ].join('\n'));
}

module.exports = { verifyDeployRoles, deployAccount };
