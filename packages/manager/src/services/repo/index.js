/**
 * Repo service: every repo the brand owns on GitHub, in the two ROLES a brand has.
 *
 *   source  `<brand.id>-omega`   the monorepo the brand is written in
 *   website `<brand.id>-<name>`  one per GitHub-hosted web target, built site only
 *
 * The `repo` block's PRESENCE is the switch. One org hosts many brands, so no
 * brand ever rewrites the org's profile. A checkout whose `origin` names another
 * repo REFUSES first, or the walk would ensure a second repo beside the one the
 * brand lives in (docs/manager/repo.md).
 */
const chalk = require('chalk').default;
const { repoBlock, sourceRepo, brandVisibility } = require('@omega.js/config');
const { assertOriginMatches } = require('@omega.js/devkit/git-remote');
const { createServiceRunner } = require('../../lib/service-runner.js');
const { createGitHub } = require('./lib/github.js');
const { ghGate } = require('../../lib/gh-gate.js');

module.exports.run = createServiceRunner({
  serviceDir: __dirname,
  setup: (context) => {
    const block = repoBlock(context.brandConfig);

    if (!block) {
      return { skip: true, reason: 'no repo.owner configured (set repo: { owner } in config/omega.json5)' };
    }

    // A brand that declares an owner but no `brand.id` has half an address, and
    // half an address addresses nothing: every repo name derives from the id.
    const source = sourceRepo(context.brandConfig);
    if (!source) {
      throw new Error(`repo.owner is ${block.owner} but the config names no brand.id: every repo derives from <brand.id>-<role>, so there is no repo to ensure`);
    }

    // Before any ensure, and on a dry run too (it only reads): a plan against
    // a repo the checkout does not point at is the same mistake, previewed.
    const { env } = context.options || {};
    assertOriginMatches({ dir: context.brandRoot, config: context.brandConfig, env });

    const visibility = brandVisibility(context.brandRoot);
    console.log(`    Repo: ${chalk.cyan(source.slug)} ${chalk.dim(`(${visibility})`)}`);

    // Tests inject a fake client via context.githubApi; the real one needs gh
    // installed and signed in (a headless walk skips a signed-out gh)
    let github = context.githubApi;
    if (!github) {
      const skip = ghGate(context);
      if (skip) return skip;
      github = createGitHub({ env });
    }

    // ONE plan read per walk (#883): the plan is the OWNER's, not a target's, so
    // a brand with three web targets still asks GitHub once. Lazy, so a brand
    // with no website role never asks at all.
    let plan = null;
    const ownerPlan = () => {
      if (plan === null) plan = github.ownerPlan(block.owner);
      return plan;
    };

    return { githubApi: github, repoBlock: block, sourceRepoInfo: source, brandVisibility: visibility, ownerPlan };
  },
});
