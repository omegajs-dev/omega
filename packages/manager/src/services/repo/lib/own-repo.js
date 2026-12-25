/**
 * One repo the brand owns, made or corrected, the one road of both repo steps: devkit's
 * ensure says first what it would do (`dryRun`, which only reads), and that is the change.
 */
const chalk = require('chalk').default;

const { change } = require('../../../lib/change.js');

/**
 * Bring one repo in line with what the brand declares.
 *
 * @param {object} context - Handler context, `githubApi` the service's GitHub client
 * @param {object} repo - What devkit's ensureRepo takes: `owner`, `name`, `private`, `description`, …
 * @returns {Promise<{ exists: boolean, created: boolean }>} `exists` is false when GitHub refused to
 *   make it. A dry run answers for what a real one would find
 */
async function ensureOwnRepo(context, repo) {
  const { githubApi: github, options = {} } = context;

  const { missing: isNew = false, planned } = github.ensureRepo(repo, { dryRun: true });
  if (planned.length === 0) {
    console.log(`      ${chalk.green('✓')} ${chalk.cyan(`${repo.owner}/${repo.name}`)} already configured`);
    return { exists: true, created: false };
  }

  const made = await change(context, {
    what: isNew ? planned[0] : `update ${planned.join(', ')}`,
    write: () => github.ensureRepo(repo, { dryRun: false }),
  });

  return { exists: !isNew || Boolean(made || options.dryRun), created: isNew && Boolean(made) };
}

module.exports = { ensureOwnRepo };
