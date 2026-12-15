// release: trigger the GitHub Actions Build & Release workflow, then follow the
// run it started. Both halves are devkit's, shared by every target: the deploy
// lane (`deployViaDispatch`) and the run follower (`followRun`, which fails on
// any conclusion but success). The lane: docs/shared/deploys.md.
//
// Everything is teed to <root>/logs/deploy.log (docs/shared/logging.md).

const path     = require('path');

const attachLogFile = require('../utils/attach-log-file.js');
const { deployViaDispatch, dispatchTarget, laneLabel, resolveToken } = require('@omega.js/devkit/deploy');
const { followRun } = require('@omega.js/devkit/deploy-follow');
const { shownFile } = require('@omega.js/devkit/typed-path');
const { targetNameFromDir } = require('@omega.js/config');
const build = require('../build.js');

const logger = build.logger('release');

module.exports = async function release(options = {}) {
  const { env } = options;
  const projectRoot = process.cwd();
  // The DRY RUN arrives here too ([#895](https://github.com/Omega-JS-Stack/omega/issues/895)):
  // this verb is desktop's one dispatch call site, so the plan a preview prints
  // is built by the very call a real run sends, threading the ref and the
  // snapshot sha the same way.
  const dryRun = !!(options.dryRun || options['dry-run']);

  // The whole verb in one file, from its first line (#873), the token refusal
  // below included: a caller that hands the writers back afterwards then pops
  // THIS layer, never the one under it. A no-op when `omega deploy` delegated
  // here and already attached this exact path.
  const logPath = path.join(projectRoot, 'logs', 'deploy.log');
  attachLogFile(logPath, { env });

  // devkit's token chain (`GH_TOKEN`, `GITHUB_TOKEN`, `gh auth token`), never the
  // bare variable: most machines are signed in with `gh` and hold no variable.
  // A dry run needs none, since every step under it is a read or a plan.
  if (!dryRun && !resolveToken({ env })) {
    throw new Error('No GitHub token: set GH_TOKEN in .env (or GITHUB_TOKEN in the shell), or sign in with `gh auth login`, so we can dispatch the workflow.');
  }

  // The CI dispatch address: the brand's own repo, and the workflow file the
  // scaffold actually wrote (`desktop-build.yml` at the brand root inside a
  // monorepo, plain `build.yml` standalone).
  const { owner, repo, workflow: WORKFLOW_FILE } = dispatchTarget({ projectRoot, config: build.getConfig({ env }), workflow: 'build.yml' });

  // --platforms / --platform goes out as a workflow input: one value, a comma
  // list, or 'all'. `inputs` is attached only when the flag was passed, so a
  // workflow with no `platforms` input declared keeps working.
  const platforms = options.platforms || options.platform || null;

  const platformsLabel = platforms ? ` (platforms=${platforms})` : '';
  if (!dryRun) {
    logger.log(`Triggering ${owner}/${repo} workflow ${WORKFLOW_FILE}${platformsLabel}...`);
  }

  // 1. Mark a "before" timestamp so the follower identifies the run we just
  // dispatched rather than the one before it.
  const since = new Date();

  // 2. Deliver the brand and dispatch, through the ONE lane (#872, #915): the
  // composed workflows to the repo's default branch when they differ, the brand
  // folder to `omega-deploy`, which is the ref this dispatches. An explicit
  // `--ref` still wins.
  const { plan, lane, sha } = await deployViaDispatch({
    workflow: WORKFLOW_FILE,
    owner,
    repo,
    dir: projectRoot,
    ref: options.ref,
    inputs: platforms ? { platforms: String(platforms) } : undefined,
    // The brand root's one snapshot for the whole fan-out, when a brand-root
    // deploy spawned this verb (#901): the push is done, so this run
    // dispatches against that sha instead of pushing over it. Nobody types it.
    snapshot: options.snapshot,
    dryRun,
    logger,
    env,
  });

  // The plan IS the dry run: what would be sent, and nothing sent.
  if (dryRun) {
    logger.log(`DRY RUN (${laneLabel(lane)}), would send:`);
    logger.log(`  ${plan.method} ${plan.url}`);
    logger.log(`  body: ${JSON.stringify(plan.body)}`);
    logger.log(`  then watch: ${plan.runsUrl}`);
    return;
  }

  logger.log(`Dispatched ${WORKFLOW_FILE} (${laneLabel(lane, sha)}): CI builds, signs, and publishes the release artifacts.`);
  // The ONE runs-url formula is the plan's (`buildDispatch`), the same line
  // backend, web and the extension print: rebuilt by hand here, it was a second
  // copy of an address the dispatch already answered.
  logger.log(`Watch: ${plan.runsUrl}`);

  require('@omega.js/devkit/deploy-record').recordDeploy({ dir: projectRoot, target: targetNameFromDir(projectRoot) || 'desktop', detail: { method: 'release-dispatch' } });

  // 3. Follow the run to its verdict: a red run throws, so this verb exits 1. The
  // run must also be building the tree this deploy pushed; on the push lane there
  // is no sha and that check is off, because the run head there is the
  // developer's own commit.
  const { conclusion } = await followRun({
    owner,
    repo,
    workflow: WORKFLOW_FILE,
    since,
    headSha: sha,
    token: resolveToken({ env }),
    logger,
  });

  logger.log(`Logs: ${shownFile(logPath, { env })}`);

  return conclusion;
};
