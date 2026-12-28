/**
 * Content-publish implies deploy. After a post's commit (create, edit or delete)
 * lands in the brand's repo, dispatch the website's build workflow. `deploy: false`
 * opts out; plain code/config commits deploy nothing (scaffolded workflows carry
 * no push triggers). Non-fatal: the commit stands either way; the outcome
 * surfaces in the response payload as `deployDispatched`.
 */
const { buildDispatch, dispatchWorkflow, SNAPSHOT_REF } = require('@omega.js/devkit/deploy');
const { composedWorkflowNameFor } = require('@omega.js/devkit/ci-workflows');
const { deployBranchHead } = require('../lib/deploy-branch.js');
const env = require('../../../libraries/env.js');
const { redactTextForLog } = require('../../../helpers/log-redaction.js');

const WORKFLOW = 'build.yml';

module.exports = async function dispatchDeploy(ctx, octokit, data) {
  data.deploy = data.deploy !== false;
  if (!data.deploy) {
    return data;
  }

  const owner = data.githubUser;
  const repo = data.githubRepo;
  // The post landed in the brand's SOURCE monorepo, where every target's CI has a
  // per-target name, and devkit owns that naming rule. The backend holds the target
  // NAME and no checkout, so it asks the name-taking form.
  const workflow = composedWorkflowNameFor(data.target, WORKFLOW);

  try {
    // The DEPLOY branch, never the default one: it holds the framework tarballs, the
    // rewritten manifests and the lockfile from the last local deploy. The default
    // branch's `file:` specs name folders the runner does not have.
    if (!await deployBranchHead({ octokit, owner, repo })) {
      // No fallback to building the default branch: a green run of the wrong
      // tree is worse than a post that waits for a deploy.
      throw new Error(`no deploy branch yet: run omega deploy once from the brand (${owner}/${repo} has no ${SNAPSHOT_REF})`);
    }

    const plan = buildDispatch({ owner, repo, workflow: workflow, ref: SNAPSHOT_REF });

    await dispatchWorkflow(plan, { token: env.get('GH_TOKEN') });
    data.deployDispatched = true;
    ctx.log(`dispatchDeploy(): dispatched ${workflow} on ${owner}/${repo}@${SNAPSHOT_REF}`);
  } catch (e) {
    data.deployDispatched = false;
    ctx.warn(`dispatchDeploy(): deploy dispatch failed (the commit stands): ${redactTextForLog(e.message)}`);
  }

  return data;
};
