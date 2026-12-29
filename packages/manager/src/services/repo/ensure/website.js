/**
 * The WEBSITE role: one `<brand.id>-<target name>` repo per web target GitHub
 * hosts, holding the BUILT site only, with Pages serving it.
 *
 * Its visibility is NOT the brand's: Pages on a private repo is a paid feature,
 * so a private brand on a free org gets a PUBLIC site repo, which carries no
 * source, instead of having to publish the monorepo.
 *
 * Pages is configured once the branch exists, which the first deploy pushes. That
 * deploy turns Pages on by itself, so a fresh repo owes this walk nothing.
 */
const chalk = require('chalk').default;
const { targetsOfType, hostingProvider, websiteRepo, targetUrl, pagesHost } = require('@omega.js/config');
const { change } = require('../../../lib/change.js');
const { ensureOwnRepo } = require('../lib/own-repo.js');

// GitHub Pages serves the built site from this branch, the one every OMEGA web
// deploy pushes to.
const PAGES_BRANCH = 'gh-pages';

/**
 * Whether the site repo is private, and the one-line WHY the plan prints.
 *
 * @param {string} visibility - The brand's visibility ('private' | 'public').
 * @param {function} ownerPlan - The memoized owner-plan read.
 * @param {string} owner - The brand's GitHub owner.
 * @returns {{ private: boolean, visibility: string, reason: string }}
 */
function resolveVisibility(visibility, ownerPlan, owner) {
  if (visibility !== 'private') {
    return { private: false, visibility: 'public', reason: 'the brand is public' };
  }

  const plan = ownerPlan();

  // A free owner cannot serve Pages from a private repo at all, so the built
  // site is public: it is a build output, and the source stays private.
  if (plan === 'free') {
    return { private: false, visibility: 'public', reason: 'free plan' };
  }

  return { private: true, visibility: 'private', reason: `${owner} is on the ${plan} plan` };
}

/**
 * Reconcile one website repo, and its Pages, per GitHub-hosted web target.
 *
 * @param {object} context - The service context: githubApi, repoBlock, ownerPlan,
 *   brandVisibility, brandConfig, options.
 * @returns {Promise<object>} A handler return: `{ output }`.
 */
module.exports = async function ensureWebsiteRepos(context) {
  const { brandConfig, repoBlock: block, brandVisibility: visibility, ownerPlan } = context;

  const hosted = targetsOfType(brandConfig, 'web').filter((entry) => hostingProvider(brandConfig, entry.name) === 'github');

  if (!hosted.length) {
    console.log(`      ${chalk.dim('⊘ No GitHub-hosted web target, no website repo to own')}`);
    return { output: { website: { skipped: 'no GitHub-hosted web target' } } };
  }

  const repos = [];

  for (const entry of hosted) {
    const repo = websiteRepo(brandConfig, entry.name);
    const url = targetUrl(brandConfig, entry.name);
    // The config's ONE derivation, shared with the web deploy that writes the
    // CNAME file: a `*.github.io` address is no custom domain at all.
    const host = pagesHost(brandConfig, entry.name);
    const wanted = resolveVisibility(visibility, ownerPlan, block.owner);

    console.log(`      ${chalk.cyan(repo.slug)} ${chalk.dim(`(${wanted.visibility}: ${wanted.reason})`)}`);

    const { exists } = await ensureOwnRepo(context, {
      owner: repo.owner,
      name: repo.name,
      private: wanted.private,
      // The WHY is this role's alone, so it travels with the visibility and
      // devkit states it on the create line it composes.
      reason: wanted.reason,
      description: `${brandConfig.brand?.name || brandConfig.brand?.id} website (${entry.name})`,
      ...(url ? { homepage: url } : {}),
    });
    if (!exists) continue;

    const pagesPending = await servePages(context, {
      owner: repo.owner,
      name: repo.name,
      branch: PAGES_BRANCH,
      ...(host ? { cname: host } : {}),
    });

    repos.push({
      target: entry.name,
      slug: repo.slug,
      visibility: wanted.visibility,
      reason: wanted.reason,
      ...(pagesPending ? { pagesPending: true } : {}),
    });
  }

  return { output: { website: { repos } } };
};

/**
 * Serve a site repo's branch through GitHub Pages: devkit's ensure says first what it
 * would do (`dryRun`, which only reads), and that is the change.
 *
 * @param {object} context - The service context.
 * @param {object} pages - What devkit's ensurePages takes: `owner`, `name`, `branch`, `cname`.
 * @returns {Promise<boolean>} Whether Pages waits for the first deploy to push the branch.
 */
async function servePages(context, pages) {
  const { githubApi: github } = context;

  const { planned, pending = false } = github.ensurePages(pages, { dryRun: true, logger: { log: () => {} } });
  if (pending) {
    console.log(`      ${chalk.dim(`${pages.owner}/${pages.name}: the website's own deploy turns Pages on, after its first push`)}`);
  }

  if (planned.length > 0) {
    await change(context, {
      what: `set up ${planned.join(', ')}`,
      write: () => github.ensurePages(pages, { dryRun: false }),
    });
  }
  return pending;
}
