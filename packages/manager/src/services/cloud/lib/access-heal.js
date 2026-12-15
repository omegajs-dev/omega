/**
 * Cloud access self-heal. The manage identity (the brand's Google OAuth token
 * store) can lack a role on the brand's project, when another account made it.
 * Each OTHER account the local gcloud is signed in to is asked, in turn, to
 * grant the role, then the probe re-runs through a short IAM-propagation window.
 *
 * With no local gcloud, no able account or an unknowable identity the original
 * error stands: it names the acting account and the manual remedies.
 */
const { execFileSync } = require('node:child_process');
const chalk = require('chalk').default;

// A fresh IAM grant can take a few seconds to propagate to API authz.
const PROPAGATION_PROBES = 8;
const PROPAGATION_DELAY_MS = 4000;

// roles/owner is the ideal grant, but a project OUTSIDE an organization only
// takes a new owner by console INVITATION: the API rejects the binding. The
// fallback pair covers every cloud operation but LINKING billing; a linked
// project only needs the billing READ, which editor has.
const ROLE_SETS = [
  ['roles/owner'],
  ['roles/editor', 'roles/firebase.admin'],
];

/** The most useful single line of a failed gcloud invocation. */
function gcloudReason(error) {
  const text = (error.stderr ? error.stderr.toString() : '') || error.message || '';
  return text.trim().split('\n').filter(Boolean).pop() || 'unknown gcloud failure';
}

/** Run gcloud with args, returning stdout — throws on any failure. */
function gcloud(args, { env = process.env } = {}) {
  return execFileSync('gcloud', args, { stdio: ['ignore', 'pipe', 'pipe'], env }).toString();
}

/**
 * Ensure the manage identity can access the project, healing the grant if a
 * local gcloud account is able to. A test fake with no probe skips the heal.
 * @param {Object} options
 * @param {Object} options.firebaseApi - FirebaseAPI (or test fake)
 * @param {string} options.projectId
 * @param {Object} [options.env] - the environment gcloud runs in (default `process.env`)
 * @param {Function} [options.exec] - gcloud runner, injectable for tests
 * @param {Function} [options.log] - line logger (default console.log)
 * @param {number} [options.delayMs] - propagation retry delay override
 * @returns {Promise<{healed: boolean, probed?: boolean, grantor?: string, manageEmail?: string}>}
 */
async function ensureProjectAccess({ firebaseApi, projectId, env, exec = (args) => gcloud(args, { env }), log = console.log, delayMs = PROPAGATION_DELAY_MS }) {
  if (typeof firebaseApi.probeProjectAccess !== 'function') {
    return { healed: false, probed: false };
  }

  // null = accessible; a PERMISSION_DENIED error object = the seam;
  // anything else (network, 404, …) is a genuine fault and rethrows.
  const probe = async () => {
    try {
      await firebaseApi.probeProjectAccess(projectId);
      return null;
    } catch (error) {
      if (error.status === 'PERMISSION_DENIED' || error.status === 403) {
        return error;
      }
      throw error;
    }
  };

  let denied = await probe();
  if (!denied) {
    return { healed: false, probed: true };
  }

  const manageEmail = await firebaseApi.auth?.getAccountEmail?.();
  if (!manageEmail) {
    throw denied;
  }

  let accounts;
  try {
    accounts = JSON.parse(exec(['auth', 'list', '--format=json'])).map((entry) => entry.account).filter(Boolean);
  } catch {
    throw denied; // no local gcloud (or not authed) — the heal lane is absent
  }

  const candidates = accounts.filter((account) => account.toLowerCase() !== manageEmail.toLowerCase());
  for (const account of candidates) {
    let granted = null;
    for (const roles of ROLE_SETS) {
      try {
        log(`      ${chalk.dim('→')} Access heal: granting ${chalk.cyan(manageEmail)} ${chalk.cyan(roles.join(' + '))} on ${chalk.cyan(projectId)} via local gcloud (${chalk.cyan(account)})`);
        for (const role of roles) {
          exec([
            'projects', 'add-iam-policy-binding', projectId,
            `--member=user:${manageEmail}`, `--role=${role}`,
            `--account=${account}`, '--quiet', '--format=none',
          ]);
        }
        granted = roles;
        break;
      } catch (error) {
        log(`      ${chalk.dim(`⊘ ${roles.join(' + ')} via ${account}: ${gcloudReason(error)}`)}`);
      }
    }
    if (!granted) {
      continue; // this account can't grant anything — try the next
    }

    for (let attempt = 0; attempt < PROPAGATION_PROBES; attempt++) {
      denied = await probe();
      if (!denied) {
        return { healed: true, probed: true, grantor: account, manageEmail, roles: granted };
      }
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }

  throw denied;
}

module.exports = { ensureProjectAccess, PROPAGATION_PROBES };
