/**
 * Cloud access self-heal. The manage identity (the brand's Google OAuth token
 * store) can lack a role on the brand's project, when another account made it.
 * Each OTHER account the local gcloud is signed in to is asked, in turn, to
 * grant the role, then the probe re-runs through a short IAM-propagation window.
 *
 * It is one change of the service's setup. With no able account the original
 * error is its reason: it names the acting account and the manual remedies. With
 * no local gcloud, no other account or an unknowable identity that error is thrown.
 */
const { execFileSync } = require('node:child_process');
const chalk = require('chalk').default;
const { change } = require('../../../lib/change.js');
const { lacksRole } = require('../../../lib/google-auth.js');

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
 * @param {Object} context - Service context: `options` and the setup's `changes`
 * @param {Object} spec - `firebaseApi` (FirebaseAPI, or a test fake), `projectId`, and
 *   `env`, the environment gcloud runs in (default `process.env`)
 * @param {Function} [spec.exec] - gcloud runner, injectable for tests
 * @param {Function} [spec.log] - line logger (default console.log)
 * @param {number} [spec.delayMs] - propagation retry delay override
 * @returns {Promise<{healed: boolean, probed: boolean, grantor?: string, manageEmail?: string, roles?: string[]}|null>} Null: planned, or refused by every account
 * @throws {Error} Google's refusal, when there is no account to ask, or when it is not for a missing role
 */
async function ensureProjectAccess(context, { firebaseApi, projectId, env, exec = (args) => gcloud(args, { env }), log = console.log, delayMs = PROPAGATION_DELAY_MS }) {
  if (typeof firebaseApi.probeProjectAccess !== 'function') {
    return { healed: false, probed: false };
  }

  // null = accessible; an error object = the missing role, the seam. Anything else
  // (network, 404, a permission the sign-in was never given) no role mends: it rethrows.
  const probe = async () => {
    try {
      await firebaseApi.probeProjectAccess(projectId);
      return null;
    } catch (error) {
      if (lacksRole(error)) return error;
      throw error;
    }
  };

  const denied = await probe();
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
  if (candidates.length === 0) {
    throw denied;
  }

  // The strongest set of roles this account can give, or null when it can give none
  const grantFrom = (account) => {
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
        return roles;
      } catch (error) {
        log(`      ${chalk.dim(`⊘ ${roles.join(' + ')} via ${account}: ${gcloudReason(error)}`)}`);
      }
    }
    return null;
  };

  // One change, however many accounts it takes: one that cannot give the role is no failure while another is left
  const made = await change(context, {
    what: `give ${manageEmail} a role on the project ${projectId}`,
    write: async () => {
      for (const account of candidates) {
        const roles = grantFrom(account);
        if (!roles) continue;

        for (let attempt = 0; attempt < PROPAGATION_PROBES; attempt++) {
          if (!await probe()) return { grantor: account, roles };
          await new Promise((resolve) => setTimeout(resolve, delayMs));
        }
      }
      throw denied;
    },
  });

  return made && { healed: true, probed: true, manageEmail, ...made.answer };
}

module.exports = { ensureProjectAccess, PROPAGATION_PROBES };
