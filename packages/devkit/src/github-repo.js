/**
 * The GitHub repo boundary, ONE home: every repo a brand owns is created,
 * reconciled and served from here.
 *
 * Transport: the `gh` CLI through execFile with an ARGV ARRAY, never a shell
 * string, so a brand-config value can never inject a command. Auth is gh's own
 * (its session, or GH_TOKEN/GITHUB_TOKEN): nothing here reads or logs a token.
 *
 * Every ensure is IDEMPOTENT and answers `{ created, changed, planned }`, where
 * `planned` lists in words what the call does, or WOULD do under `dryRun`.
 */

const { execFileSync } = require('node:child_process');
const { refusedCall } = require('@omega.js/config/env-permissions');
const { envSchemaEntry } = require('@omega.js/config/env-schema');

// GitHub Pages serves the built site from one branch, the same one every OMEGA
// web deploy pushes to.
const DEFAULT_PAGES_BRANCH = 'gh-pages';

// The plan name GitHub reports for a free org, and the answer for an owner
// with no plan to read (a user account): the two cases that cannot host a
// private Pages site.
const FREE_PLAN = 'free';

// The one line each unusable gh state fails with: the command that fixes it.
const GH_STATE_ERRORS = {
  missing: 'GitHub CLI (gh) is not installed. Install from: https://cli.github.com/',
  'signed-out': `GitHub CLI is not authenticated. Run: ${envSchemaEntry('GH_TOKEN').signIn.run} (or set GH_TOKEN in the brand .env)`,
};

/**
 * The call as the permission list reads it: `<METHOD> <address>` for an `api` one, else gh's own words.
 * @param {string[]} args - The argv after `gh`.
 * @returns {string}
 */
function callOf([command, ...words]) {
  if (command !== 'api') return [command, ...words].join(' ');

  const at = words.indexOf('-X');
  return [at === -1 ? 'GET' : words[at + 1], ...words].join(' ');
}

/**
 * The error of a failed call, worded as a missing permission when that is what GitHub refused: a
 * 403 on which gh names the scope, or an answer that says a token has no access. Any other 403 is
 * about the person or too many calls, and a 404 stays "not there".
 * @param {Error} error - gh's failure, with its `stderr` as text, which it keeps.
 * @param {string[]} args - The argv after `gh`.
 * @param {object} [options] - `env` and `keyName`, as gh() takes them.
 * @returns {Error} The same error, with config's `refused` when it is worded so.
 */
function readRefusal(error, args, { env, keyName } = {}) {
  // GitHub's answer alone: gh's advice under it is for its own sign-in. A call gh makes over
  // GraphQL, such as `repo create`, is answered with no status
  const isAnswer = (line) => /\bHTTP 403\b/i.test(line) || /^GraphQL: .*Resource not accessible by/i.test(line);
  const answer = error.stderr.split('\n').find(isAnswer);
  const [, id] = /needs the "([^"]+)" scope/.exec(error.stderr) || [];
  if (!answer || !(id || /Resource not accessible by/i.test(answer))) return error;

  return refusedCall(error, { key: 'GH_TOKEN', call: callOf(args), id, said: answer.replace(/^(gh|GraphQL): /, ''), env, keyName });
}

/**
 * Run `gh` with an argv array and return its trimmed stdout.
 * @param {string[]} args - The argv after `gh` (e.g. ['api', 'repos/o/r']).
 * @param {object} [options]
 * @param {function} [options.execFn] - Injectable `(file, args, opts) => stdout` (tests).
 * @param {string} [options.input] - The text sent on stdin, such as a JSON body for `--input -` (default: none).
 * @param {number} [options.timeout] - Milliseconds before the call is given up on (default: none).
 * @param {object} [options.env] - The environment `gh` runs in and is found on (default: process.env).
 * @param {string} [options.keyName] - The key of `env` whose token this one call acts with, in place of gh's own.
 * @returns {string} Trimmed stdout ('' when gh printed nothing).
 * @throws {Error} When gh exits non-zero or times out, carrying its stderr (`.stderr`: every line, trimmed, '' when gh printed none), and, for a missing permission, config's `refused`.
 */
function gh(args, options = {}) {
  const { env = process.env, input, keyName, timeout } = options;
  const execFn = options.execFn || execFileSync;
  const ghEnv = keyName ? { ...env, GH_TOKEN: env[keyName] } : env;

  try {
    return String(execFn('gh', args, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], input, timeout, env: ghEnv })).trim();
  } catch (error) {
    const stderr = String(error.stderr || '').trim();
    const failure = Object.assign(new Error(`gh ${args.join(' ')} failed: ${stderr || error.message.trim()}`), { stderr });
    throw readRefusal(failure, args, { env, keyName });
  }
}

/**
 * Probe gh once: the state, plus the first line of gh's stderr when `gh api user`
 * failed (a rate limit or a network error reads there, not as a sign-in).
 *
 * @param {object} [options] - `execFn` and `env`, see gh().
 * @returns {{ state: 'ready'|'missing'|'signed-out', detail: string }}
 */
function probeGh(options = {}) {
  const { execFn, env } = options;
  try {
    gh(['--version'], { execFn, env });
  } catch {
    return { state: 'missing', detail: '' };
  }

  try {
    gh(['api', 'user'], { execFn, env });
  } catch (error) {
    return { state: 'signed-out', detail: error.stderr.split('\n', 1)[0] };
  }

  return { state: 'ready', detail: '' };
}

/**
 * Whether gh can work here: installed, and signed in. Sign-in is proven by a
 * real call (`gh api user`), never by `gh auth status`, which refuses a
 * GH_TOKEN every API call accepts.
 *
 * @param {object} [options] - `execFn` and `env`, see gh().
 * @returns {'ready'|'missing'|'signed-out'}
 */
function ghState(options = {}) {
  return probeGh(options).state;
}

/**
 * Assert a usable gh before the first call, so a run names the fix up front
 * instead of failing four calls deep.
 *
 * @param {object} [options] - `execFn` and `env`, see gh().
 * @param {{ state: string, detail: string }} [options.probe] - A probeGh() answer already read, so gh is not probed again.
 * @throws {Error} The install line when gh is missing, the sign-in line (plus `: <gh's stderr>` when it printed one) when it is signed out.
 */
function assertGhReady(options = {}) {
  const { state, detail } = options.probe || probeGh(options);
  if (state !== 'ready') {
    throw new Error(detail ? `${GH_STATE_ERRORS[state]}: ${detail}` : GH_STATE_ERRORS[state]);
  }
}

/**
 * Run a `gh` call whose output is JSON.
 * @param {string[]} args - The argv after `gh`.
 * @param {object} [options] - See gh().
 * @returns {object|null} The parsed body, or null when gh printed nothing.
 */
function ghJson(args, options = {}) {
  const out = gh(args, options);
  return out ? JSON.parse(out) : null;
}

/**
 * The HTTP status GitHub answered a failed `gh` call with, which gh prints on
 * stderr. Never read it off the message, which holds the endpoint: a repo may be
 * named 404.
 * @param {Error} error - What a gh call threw.
 * @returns {number|null} The status, or null when stderr names none (a body that is not JSON, no network).
 */
function httpStatus(error) {
  const status = /\bHTTP (\d{3})\b/i.exec(error.stderr || '');
  return status ? Number(status[1]) : null;
}

/**
 * A missing resource, told from a real failure: a 404 is the answer "it does not
 * exist" and anything else is a problem to raise.
 * @param {Error} error - What a gh call threw.
 * @returns {boolean}
 */
function isNotFound(error) {
  return httpStatus(error) === 404;
}

/**
 * A repo with nothing to read, told from a real failure: not there, or no such
 * branch in it yet (404), or no commit in it yet (409).
 * @param {Error} error - What a gh call threw.
 * @returns {boolean}
 */
function isMissingOrEmpty(error) {
  return isNotFound(error) || httpStatus(error) === 409;
}

/**
 * A repository's API record.
 * @param {string} owner - Org or user.
 * @param {string} name - Repo name.
 * @param {object} [options] - See gh().
 * @returns {object|null} The repo json, or null when it does not exist.
 */
function getRepo(owner, name, options = {}) {
  try {
    return ghJson(['api', `repos/${owner}/${name}`], options);
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
}

/**
 * Create a repo when it is missing, else reconcile the three facts a brand declares
 * about it: its visibility, its description and its homepage.
 * @param {object} repo - `owner` (org or user), `name`, `description` and `homepage` (an empty one is left as GitHub has it).
 * @param {boolean} [repo.private] - Visibility (default private).
 * @param {string} [repo.reason] - Why this visibility, stated on the create line the plan prints.
 * @param {boolean} [repo.autoInit] - Create with a first commit: a releases repo needs one (a tag needs
 *   a commit); a repo whose history is pushed from a machine must not, or that push has to fight it.
 * @param {object} [options] - `execFn` and `env`, see gh().
 * @param {boolean} [options.dryRun] - Build the plan and touch nothing.
 * @returns {{ created: boolean, changed: boolean, missing?: true, planned: string[] }} `missing` on a dry run whose repo GitHub does not have.
 */
function ensureRepo(repo, options = {}) {
  const { owner, name } = repo;
  const slug = `${owner}/${name}`;
  const isPrivate = repo.private !== false;
  const existing = getRepo(owner, name, options);

  if (!existing) {
    const planned = [`create ${slug} (${isPrivate ? 'private' : 'public'}${repo.reason ? `: ${repo.reason}` : ''})`];
    if (options.dryRun) return { created: false, changed: false, missing: true, planned };

    const args = ['repo', 'create', slug, isPrivate ? '--private' : '--public'];
    if (repo.description) args.push('--description', repo.description);
    if (repo.homepage) args.push('--homepage', repo.homepage);
    if (repo.autoInit) args.push('--add-readme');
    gh(args, options);

    return { created: true, changed: false, planned };
  }

  const fields = [];
  const planned = [];

  if (existing.private !== isPrivate) {
    fields.push('-F', `private=${isPrivate}`);
    planned.push(`${slug}: ${isPrivate ? 'public -> private' : 'private -> public'}`);
  }

  if (repo.description && existing.description !== repo.description) {
    fields.push('-f', `description=${repo.description}`);
    planned.push(`${slug}: description -> ${repo.description}`);
  }

  if (repo.homepage && existing.homepage !== repo.homepage) {
    fields.push('-f', `homepage=${repo.homepage}`);
    planned.push(`${slug}: homepage -> ${repo.homepage}`);
  }

  if (!fields.length) return { created: false, changed: false, planned };
  if (options.dryRun) return { created: false, changed: false, planned };

  gh(['api', `repos/${slug}`, '-X', 'PATCH', ...fields], options);

  return { created: false, changed: true, planned };
}

/**
 * A repo's GitHub Pages configuration.
 * @param {string} owner - Org or user.
 * @param {string} name - Repo name.
 * @param {object} [options] - See gh().
 * @returns {object|null} The pages json, or null when Pages is off.
 */
function getPages(owner, name, options = {}) {
  try {
    return ghJson(['api', `repos/${owner}/${name}/pages`], options);
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
}

/**
 * Whether a branch exists on a repo.
 * @param {string} owner - Org or user.
 * @param {string} name - Repo name.
 * @param {string} branch - Branch name.
 * @param {object} [options] - See gh().
 * @returns {boolean}
 */
function branchExists(owner, name, branch, options = {}) {
  try {
    ghJson(['api', `repos/${owner}/${name}/branches/${branch}`], options);
    return true;
  } catch (error) {
    if (isNotFound(error)) return false;
    throw error;
  }
}

/**
 * Point GitHub Pages at the deploy branch and, when the target has one, at its
 * custom domain. The branch only exists once the FIRST deploy pushed it, so a
 * fresh website repo reports `pending` and the next walk finishes the job.
 * @param {object} pages - The repo to serve: `owner` (org or user) and `name`.
 * @param {string} [pages.branch] - Source branch (default gh-pages).
 * @param {string} [pages.cname] - Custom domain (the host the target is served at).
 * @param {object} [options] - `logger` (`{ log }`, default console), and `execFn` and `env`, see gh().
 * @param {boolean} [options.dryRun] - Build the plan and touch nothing.
 * @returns {{ created: boolean, changed: boolean, planned: string[], pending?: boolean }}
 */
function ensurePages(pages, options = {}) {
  const { owner, name, cname } = pages;
  const branch = pages.branch || DEFAULT_PAGES_BRANCH;
  const slug = `${owner}/${name}`;
  const logger = options.logger || console;

  if (!branchExists(owner, name, branch, options)) {
    logger.log(`${slug} has no ${branch} branch yet: Pages configures after the first deploy`);
    return { created: false, changed: false, planned: [], pending: true };
  }

  const existing = getPages(owner, name, options);
  const planned = [];

  if (!existing) {
    planned.push(`pages ${slug}: ${branch}${cname ? ` -> ${cname}` : ''}`);
    if (options.dryRun) return { created: false, changed: false, planned };

    gh(['api', `repos/${slug}/pages`, '-X', 'POST', '-f', `source[branch]=${branch}`, '-f', 'source[path]=/'], options);
    if (cname) gh(['api', `repos/${slug}/pages`, '-X', 'PUT', '-f', `cname=${cname}`], options);

    return { created: true, changed: false, planned };
  }

  const sourceBranch = existing.source ? existing.source.branch : undefined;
  let changed = false;

  if (sourceBranch !== branch) {
    planned.push(`pages ${slug}: ${sourceBranch || 'none'} -> ${branch}`);
    if (!options.dryRun) {
      gh(['api', `repos/${slug}/pages`, '-X', 'PUT', '-f', `source[branch]=${branch}`, '-f', 'source[path]=/'], options);
      changed = true;
    }
  }

  if (cname && existing.cname !== cname) {
    planned.push(`pages ${slug}: domain -> ${cname}`);
    if (!options.dryRun) {
      gh(['api', `repos/${slug}/pages`, '-X', 'PUT', '-f', `cname=${cname}`], options);
      changed = true;
    }
  }

  return { created: false, changed, planned };
}

/**
 * An owner's GitHub plan, which is what says whether a private repo may serve
 * Pages at all: only a paid org can. A USER owner and an org whose plan the
 * token cannot read both answer `free`, the half that cannot, because guessing
 * the other way publishes a site the brand meant to keep private.
 *
 * @param {string} owner - Org or user.
 * @param {object} [options] - See gh().
 * @returns {string} 'free' or the plan name.
 */
function ownerPlan(owner, options = {}) {
  let org;
  try {
    org = ghJson(['api', `orgs/${owner}`], options);
  } catch (error) {
    if (isNotFound(error)) return FREE_PLAN;
    throw error;
  }

  return (org && org.plan && org.plan.name) || FREE_PLAN;
}

module.exports = {
  gh,
  ghJson,
  readRefusal,
  httpStatus,
  isNotFound,
  isMissingOrEmpty,
  ghState,
  probeGh,
  assertGhReady,
  GH_STATE_ERRORS,
  getRepo,
  ensureRepo,
  getPages,
  ensurePages,
  ownerPlan,
  DEFAULT_PAGES_BRANCH,
  FREE_PLAN,
};
