// release: trigger the GitHub Actions Build & Release workflow, then follow the
// run it started. Both halves are devkit's one function, shared by every target
// (`dispatchAndFollow`, which fails on any conclusion but success). The lane:
// docs/shared/deploys.md.
//
// Everything is teed to <root>/logs/deploy.log (docs/shared/logging.md).

const path     = require('path');

const attachLogFile = require('../utils/attach-log-file.js');
const { dispatchTarget, resolveToken, NO_TOKEN } = require('@omega.js/devkit/deploy');
const { dispatchAndFollow } = require('@omega.js/devkit/deploy-dispatch');
const { shownFile } = require('@omega.js/devkit/typed-path');
const build = require('../build.js');

const logger = build.logger('release');

module.exports = async function release(options = {}) {
  const { env } = options;
  const projectRoot = process.cwd();
  // The DRY RUN arrives here too:
  // this verb is desktop's one dispatch call site, so the plan a preview prints
  // is built by the very call a real run sends, threading the ref and the
  // snapshot sha the same way.
  const dryRun = !!options.dryRun;

  // The whole verb in one file, from its first line, the token refusal
  // below included: a caller that hands the writers back afterwards then pops
  // THIS layer, never the one under it. A no-op when `omega deploy` delegated
  // here and already attached this exact path.
  const logPath = path.join(projectRoot, 'logs', 'deploy.log');
  attachLogFile(logPath, { env });

  // Read first: a config the check refuses stops here, ahead of the token question
  const config = build.getConfig({ env });

  // devkit's token chain (`GH_TOKEN`, `GITHUB_TOKEN`, `gh auth token`), never the
  // bare variable: most machines are signed in with `gh` and hold no variable.
  // A dry run needs none, since every step under it is a read or a plan.
  if (!dryRun && !resolveToken({ env })) {
    throw new Error(NO_TOKEN);
  }

  // The CI dispatch address: the brand's own repo, and the workflow file the
  // scaffold actually wrote (`desktop-build.yml` at the brand root inside a
  // monorepo, plain `build.yml` standalone).
  const { owner, repo, workflow } = dispatchTarget({ projectRoot, config, workflow: 'build.yml' });

  // --platforms / --platform goes out as a workflow input: one value, a comma
  // list, or 'all'. `inputs` is attached only when the flag was passed, so a
  // workflow with no `platforms` input declared keeps working.
  const platforms = options.platforms || options.platform || null;

  const platformsLabel = platforms ? ` (platforms=${platforms})` : '';
  if (!dryRun) {
    logger.log(`Triggering ${owner}/${repo} workflow ${workflow}${platformsLabel}...`);
  }

  // The ONE lane: the composed workflows to the repo's default branch when they
  // differ, the brand folder to `omega-deploy`, which is the ref this dispatches.
  // An explicit `--ref` still wins.
  const { dispatched, conclusion } = await dispatchAndFollow({
    type: 'desktop',
    does: 'CI builds and signs the installers, and publishes them when releases are on.',
    workflow,
    owner,
    repo,
    dir: projectRoot,
    ref: options.ref,
    inputs: platforms ? { platforms: String(platforms) } : undefined,
    snapshot: options.snapshot,
    dryRun,
    logger,
    env,
  });
  if (!dispatched) return;

  logger.log(`Logs: ${shownFile(logPath, { env })}`);

  return conclusion;
};
