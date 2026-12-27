/**
 * The repo service's GitHub surface: @omega.js/devkit's github-repo module
 * (the ONE wrapper) plus the three org-Actions reads only this service makes.
 * Everything goes through devkit's `gh(args)` (execFile with an argv array,
 * never a shell), so a brand-config value can never inject a command.
 *
 * Auth is the ambient `gh auth` session or a GH_TOKEN/GITHUB_TOKEN in the
 * brand .env, which the walk loads before any service runs; gh honors both.
 * The gh check before the first call is lib/gh-gate.js.
 */
const {
  gh,
  ghJson,
  isNotFound,
  getRepo,
  ensureRepo,
  getPages,
  ensurePages,
  ownerPlan,
} = require('@omega.js/devkit/github-repo');

/**
 * An account (org or user): the OWNER's type, which is what tells a
 * personal-account brand (no runner groups exist) from an org one.
 * `users/{owner}` answers for both kinds.
 * @param {string} owner - Org or user login.
 * @param {object} options - `env`, the environment gh runs in.
 * @returns {object|null} The account json, or null when it does not exist.
 */
function getUser(owner, { env }) {
  try {
    return ghJson(['api', `users/${owner}`], { env });
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
}

/**
 * The org's Actions runner groups, as `{ total_count, runner_groups }`.
 * Throws on 403/404 (a token without the admin scope), which the runners
 * ensure step reads as "unreadable", never as a refusal.
 * @param {string} org - GitHub org login.
 * @param {object} options - `env`, the environment gh runs in.
 * @returns {object|null} The groups payload.
 */
function getRunnerGroups(org, { env }) {
  return ghJson(['api', `orgs/${org}/actions/runner-groups`], { env });
}

/**
 * The repositories a `visibility: selected` runner group serves, as
 * `{ total_count, repositories }`. Reads the first 100, the page ceiling
 * GitHub allows (a signer group past that is not a shape we build for).
 * Throws on 403/404 like the groups read.
 * @param {string} org - GitHub org login.
 * @param {number} groupId - The runner group's id.
 * @param {object} options - `env`, the environment gh runs in.
 * @returns {object|null} The repositories payload.
 */
function getRunnerGroupRepositories(org, groupId, { env }) {
  return ghJson(['api', `orgs/${org}/actions/runner-groups/${groupId}/repositories?per_page=100`], { env });
}

/**
 * The scopes of the token gh acts with, off the header GitHub puts on any answer: gh's own
 * sign-in and a classic token have it, a token of the fine-grained kind does not.
 * @param {object} options - `env`, the environment gh runs in.
 * @returns {string[]|null} The scopes, null for a token that lists none.
 */
function getScopes({ env }) {
  const header = /^x-oauth-scopes:(.*)$/im.exec(gh(['api', 'user', '-i'], { env }));

  return header && header[1].split(',').map((scope) => scope.trim()).filter(Boolean);
}

/**
 * The GitHub surface the repo service's steps call, built once the gh gate passed.
 * Tests pass their own object of the same shape through `context.githubApi`.
 * @param {object} [options]
 * @param {object} [options.env] - The environment every call's `gh` runs in (default `process.env`).
 * @returns {object} `{ getScopes, getRepo, ensureRepo, getPages, ensurePages, ownerPlan, getUser, getRunnerGroups, getRunnerGroupRepositories }`.
 */
function createGitHub({ env = process.env } = {}) {
  return {
    getScopes: () => getScopes({ env }),
    getRepo: (owner, name) => getRepo(owner, name, { env }),
    ensureRepo: (repo, options) => ensureRepo(repo, { ...options, env }),
    getPages: (owner, name) => getPages(owner, name, { env }),
    ensurePages: (pages, options) => ensurePages(pages, { ...options, env }),
    ownerPlan: (owner) => ownerPlan(owner, { env }),
    getUser: (owner) => getUser(owner, { env }),
    getRunnerGroups: (org) => getRunnerGroups(org, { env }),
    getRunnerGroupRepositories: (org, groupId) => getRunnerGroupRepositories(org, groupId, { env }),
  };
}

module.exports = { createGitHub };
