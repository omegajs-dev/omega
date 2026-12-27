/**
 * The onboard wizard's GitHub owner question: every owner the signed-in GitHub
 * CLI can create the brand's repos under (the user and its orgs), listed in
 * the wizard's order, and the pick that lands as `repo.owner`.
 *
 * Every call goes through devkit's `gh`, on the injected runner
 * `execFn(file, args, options)` (execFileSync by default). A missing or
 * signed-out CLI fails the first call, which skips the question, and one that
 * may not list the organizations says which permission it lacks.
 */

const chalk = require('chalk').default;
const { gh, getRepo } = require('@omega.js/devkit/github-repo');
const { sourceRepo } = require('@omega.js/config');
const { select } = require('@omega.js/devkit/prompt');

const { sortChoicesForBrand } = require('./config-flow.js');

// The GitHub page that makes a new org; the wizard prints it and asks again
const CREATE_ORG_URL = 'https://github.com/account/organizations/new';

// The choice value of "create a new org", which no GitHub login can spell
const CREATE_ORG = '__CREATE_ORG__';

// The one line a run prints when the question cannot be asked, by why
const SET_LATER = 'Set repo.owner in config/omega.json5 later.';
const OWNER_SKIP_LINE = `GitHub CLI is not signed in, so the repo owner was not set. ${SET_LATER}`;
const OWNER_REFUSED_LINE = `GitHub did not list your organizations, so the repo owner was not set. ${SET_LATER}`;

/**
 * The owners the signed-in GitHub CLI can see: the user first, then its orgs.
 *
 * @param {object} [options]
 * @param {Function} [options.execFn] - The runner: `(file, args, options) => stdout`
 * @param {object} [options.env] - The environment `gh` runs in and is found on (default: process.env)
 * @returns {Array<{ login: string, kind: 'user'|'org' }>|null} null when the CLI cannot answer (missing, signed out, or a failed call)
 * @throws {Error} The line of the permission GitHub refused a call for, `refused` as devkit's gh() gives it
 */
function listOwners({ execFn, env } = {}) {
  let user;
  let orgs;
  try {
    user = gh(['api', 'user'], { execFn, env });
    // --slurp wraps every page in one outer array, so a long org list parses whole
    orgs = gh(['api', 'user/orgs', '--paginate', '--slurp'], { execFn, env });
  } catch (error) {
    if (error.refused) throw error;
    return null;
  }

  const pages = JSON.parse(orgs);

  return [
    { login: JSON.parse(user).login, kind: 'user' },
    ...pages.flat().map((org) => ({ login: org.login, kind: 'org' })),
  ];
}

/**
 * The owner that already holds the brand's source repo (@omega.js/config's
 * `sourceRepo` under that owner), if any of them does. A probe that fails (a
 * 403 from an org's single sign-on, the network) only means that owner is not
 * the holder: the match is a hint, never a gate.
 *
 * @param {Array<{ login: string }>} owners - From listOwners()
 * @param {string} brandId - The brand id the source repo derives from
 * @param {object} [options] - `execFn` and `env`, as listOwners takes them
 * @returns {string|null} The holder's login
 */
function findRepoHolder(owners, brandId, { execFn, env } = {}) {
  const holds = (owner) => {
    try {
      const repo = sourceRepo({ brand: { id: brandId }, repo: { owner: owner.login } });
      return Boolean(getRepo(repo.owner, repo.name, { execFn, env }));
    } catch {
      return false;
    }
  };
  return owners.find(holds)?.login ?? null;
}

/**
 * The wizard's order: "create a new org" first, then the best match (the
 * holder of the brand's repo, else an owner named like the brand id), then
 * the rest alphabetically.
 *
 * @param {Array<{ login: string, kind: string }>} owners - From listOwners()
 * @param {object} match
 * @param {string} match.brandId - The brand id an owner's name is matched against
 * @param {string|null} [match.repoHolder] - The owner that already holds `<brand id>-omega`
 * @returns {Array<{ login: string|null, kind: 'create'|'user'|'org' }>} The owners in order, behind the `create` entry (no login)
 */
function orderOwners(owners, { brandId, repoHolder = null }) {
  const byLogin = new Map(owners.map((owner) => [owner.login, owner]));
  const { choices } = sortChoicesForBrand(owners, { id: brandId }, {
    getName: (owner) => owner.login,
    getValue: (owner) => owner.login,
    defaultValue: repoHolder,
  });

  return [{ login: null, kind: 'create' }, ...choices.map((choice) => byLogin.get(choice.value))];
}

/**
 * Ask which GitHub owner holds the brand's repos. Picking "create a new org"
 * prints the GitHub page for it and asks again over a fresh list. When the CLI
 * cannot answer, the origin's owner is the answer, else the skip line prints. A
 * permission it lacks is said here, since no summary follows.
 * @param {object} context
 * @param {string} context.brandId - The new brand's id
 * @param {string|null} [context.defaultOwner] - The origin remote's owner, the default answer when listed
 * @param {Function} [context.execFn] - The runner: `(file, args, options) => stdout`
 * @param {object} [context.env] - The run's environment, `gh`'s and the question's (default: process.env)
 * @returns {Promise<string|null>} The owner's login, or null when there is no answer
 */
async function askOwner({ brandId, defaultOwner = null, execFn, env }) {
  for (;;) {
    let owners = null;
    let skipLine = OWNER_SKIP_LINE;
    try {
      owners = listOwners({ execFn, env });
    } catch (error) {
      if (!error.refused) throw error;
      console.log(`${chalk.yellow('⚠')} ${error.message}`);
      skipLine = OWNER_REFUSED_LINE;
    }

    if (!owners && defaultOwner) {
      console.log(`${chalk.dim('•')} GitHub owner: ${chalk.cyan(defaultOwner)} ${chalk.dim('(the origin remote\'s; the GitHub CLI could not list owners)')}`);
      return defaultOwner;
    }
    if (!owners) {
      console.log(`${chalk.yellow('⚠')} ${skipLine}`);
      return null;
    }

    const ordered = orderOwners(owners, { brandId, repoHolder: findRepoHolder(owners, brandId, { execFn, env }) });
    const choices = ordered.map((owner) => (owner.kind === 'create'
      ? { name: '+ Create a new org', value: CREATE_ORG }
      : { name: owner.login, value: owner.login }));
    const listed = choices.some((choice) => choice.value === defaultOwner);
    const picked = await select({
      message: 'GitHub owner for the brand\'s repos:',
      choices,
      // choices[1] is the best match: the cursor never lands on "create"
      default: listed ? defaultOwner : choices[1].value,
      env,
    });
    if (picked !== CREATE_ORG) {
      return picked;
    }

    console.log(`  ${chalk.dim('→')} Create the org at ${chalk.cyan(CREATE_ORG_URL)}, then pick it below ${chalk.dim('(pick "Create a new org" again to reload the list)')}`);
  }
}

module.exports = { listOwners, findRepoHolder, orderOwners, askOwner, CREATE_ORG, CREATE_ORG_URL, OWNER_SKIP_LINE };
