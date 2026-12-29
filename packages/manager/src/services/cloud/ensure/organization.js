/**
 * Compare where the project sits with the organization the config names, on every run.
 *
 * A project in none moves only on a person's yes, since Google's support alone can undo
 * it, and one in another organization never does. No later step needs to know, so a read
 * Google refuses ends this one as warned (docs/manager/cloud.md).
 */
const chalk = require('chalk').default;
const { select } = require('@omega.js/devkit/prompt');
const { change, firstLine } = require('../../../lib/change.js');
const { landValue } = require('../../../lib/config-flow.js');
const { canPrompt, dryRunPlan, finishWith, needsInteractiveSkip } = require('../../../lib/run-gates.js');

const CONFIG_PATH = 'cloud.organizationId';

/**
 * Google's own reason for a refused read, as part of a sentence: the client's error adds
 * the acting account and its remedies on the lines below it.
 *
 * @param {Error} error
 * @returns {string}
 */
function googleReason(error) {
  return firstLine(error).replace(/^Google API Error: /, '').replace(/\.$/, '');
}

/**
 * Print one warning, and answer the return that carries it into the run's record.
 *
 * @param {string} line
 * @param {object} [facts] - What the run's record keeps
 * @returns {object} A warned handler return
 */
function warn(line, facts = {}) {
  console.log(`      ${chalk.yellow('⚠')} ${line}`);
  return { status: 'warned', reason: line, output: { organization: facts } };
}

/**
 * Move the project, on the yes just given.
 *
 * @param {object} context - Handler context
 * @param {string} organizationId
 * @param {string} named - The organization as a line names it
 * @returns {Promise<object>} The handler return
 */
async function move(context, organizationId, named) {
  const { firebaseApi: api, projectId } = context;

  const moved = await change(context, {
    what: `move ${projectId} into ${named}`,
    write: () => api.moveProject(projectId, organizationId),
    help: 'The account needs Project IAM Admin on the project and Project Creator on the organization.',
  });
  if (!moved) return { output: { organization: { id: null } } };

  if (moved.answer?.pending) {
    return warn(`Google is still moving ${projectId} into ${named}; ${finishWith('cloud')}`, { id: null, moving: organizationId });
  }
  return { output: { organization: { id: organizationId } } };
}

module.exports = async function ensureOrganization(context) {
  const { firebaseApi: api, brandConfig, companyConfig, projectId, options = {} } = context;
  const organizationId = brandConfig.cloud?.organizationId;

  if (!organizationId) {
    const companys = companyConfig?.cloud?.organizationId;
    if (organizationId === false && companys) {
      console.log(`      ${chalk.dim(`⊘ ${CONFIG_PATH} is false in config/omega.json5, and the company names ${companys}: the brand's word wins. Delete the line to follow the company.`)}`);
    }
    return {};
  }

  // === READ ===
  let current;
  let visible;
  try {
    current = await api.getProjectOrganization(projectId);
    // The account may not see every organization, so one it cannot is named by its id alone
    visible = await api.listOrganizations();
  } catch (error) {
    return warn(`Could not read which organization ${projectId} sits in: ${googleReason(error)}`);
  }
  const nameOf = (id) => {
    const found = visible.find((organization) => organization.name === `organizations/${id}`);
    return found ? `${found.displayName} (${id})` : id;
  };
  const named = nameOf(organizationId);

  if (current === organizationId) {
    console.log(`      ${chalk.green('✓')} Organization: ${named}`);
    return { output: { organization: { id: current } } };
  }

  if (current) {
    return warn(`${projectId} sits in ${nameOf(current)}, and ${CONFIG_PATH} names ${named}: omega moves no project between organizations`, { id: current });
  }

  const outside = warn(`${projectId} sits in no organization, and ${CONFIG_PATH} names ${named}`, { id: null });

  // === ASK ===
  if (options.dryRun) {
    return dryRunPlan(`ask whether to move ${projectId} into ${named}`, { output: { organization: { id: null, planned: 'ask' } } });
  }

  if (!canPrompt(options)) {
    return needsInteractiveSkip('organization', `move ${projectId} into ${named}, or leave it outside`, outside.reason);
  }

  // No choice is passed as the one that means yes, so `--yes` never answers this
  const answer = await select({
    message: `Move ${projectId} into ${named}? Its rules and access then apply to the project, and only Google's support can undo it.`,
    choices: [
      { name: 'Not now', value: 'later' },
      { name: 'Move it', value: 'move' },
      { name: 'Leave it outside, don\'t ask again', value: 'outside' },
    ],
    default: 'later',
    env: options.env,
  });

  if (answer === 'move') return move(context, organizationId, named);

  if (answer === 'outside') {
    landValue(context, CONFIG_PATH, false);
    console.log(`      ${chalk.yellow('!')} ${projectId} stays outside (${CONFIG_PATH}: false; delete the line to be asked again)`);
    return { output: { organization: { id: null, optedOut: true } } };
  }

  return outside;
};
