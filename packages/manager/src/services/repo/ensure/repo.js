/**
 * The SOURCE role: `<brand.id>-omega`, the monorepo the brand is written in, at
 * the visibility its own package.json states.
 *
 * Missing means created EMPTY: the brand exists locally, and an initial commit is
 * one the first push has to fight. No homepage either: the brand's url belongs to
 * the WEBSITE repo.
 *
 * A source repo still serving GitHub Pages is warned about, never fixed: a custom
 * domain can only be on one repo at a time, so the order is the owner's call.
 */
const chalk = require('chalk').default;
const { repoUrl } = require('@omega.js/devkit/git-remote');
const { ensureOwnRepo } = require('../lib/own-repo.js');

/**
 * Reconcile the brand's source repo, and report the Pages retirement.
 *
 * @param {object} context - The service context: githubApi, sourceRepoInfo,
 *   brandVisibility, brandConfig, options.
 * @returns {Promise<object>} A handler return: `{ status?, reason?, state }`. `state.repo` is null
 *   when GitHub refused to make the repo, which the `secrets` step reads.
 */
module.exports = async function ensureSourceRepo(context) {
  const { brandConfig, sourceRepoInfo: source, brandVisibility: visibility } = context;
  const isPrivate = visibility === 'private';

  const { exists, created } = await ensureOwnRepo(context, {
    owner: source.owner,
    name: source.name,
    private: isPrivate,
    description: brandConfig.brand?.description || '',
  });
  if (!exists) return { state: { repo: null } };

  if (created) {
    console.log(`      ${chalk.dim(`Push your local repo: git remote add origin ${repoUrl(source.owner, source.name)} && git push -u origin main`)}`);
  }

  return { ...retirementReport(context, source), state: { repo: { fullName: source.slug, private: isPrivate } } };
};

/**
 * The Pages-retirement report: warned while the source repo still serves
 * Pages, silent once it does not.
 *
 * @param {object} context - The service context (githubApi, options).
 * @param {{ owner: string, name: string, slug: string }} source - The source repo.
 * @returns {object} The `{ status, reason }` half of the handler return.
 */
function retirementReport(context, source) {
  const { githubApi: github } = context;

  // One read answers both halves: a repo that does not exist yet 404s the same
  // way a repo with Pages off does, and neither has anything to retire.
  const pages = github.getPages(source.owner, source.name);
  if (!pages) return {};

  const reason = `${source.slug} still serves GitHub Pages: the website moved to its own repo`;
  console.log(`      ${chalk.yellow('⚠')} ${reason}`);
  console.log(`      ${chalk.dim(`Retire it by hand, in this order: remove the custom domain, then \`gh api -X DELETE repos/${source.slug}/pages\`, then delete the gh-pages branch`)}`);

  return { status: 'warned', reason };
}
