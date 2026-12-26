/**
 * `omega deploy`: the explicit publish verb, since a commit never publishes.
 * It pushes a snapshot of the brand folder to `omega-deploy`, the one branch CI
 * builds, and dispatches the publish workflow: docs/shared/deploys.md.
 *
 * - --dry-run: print the exact dispatch and send nothing.
 * - --direct: build and store-publish from this machine, the command CI runs.
 *   Only a human asks for it, and it never reaches the network precheck.
 * - --no-secrets: skip that precheck.
 */
const path = require('node:path');
const build = require('../build.js');
const logger = build.logger('deploy');
const { stopError } = require('@omega.js/devkit/stop-signals');
const { startProgram, assertEnded } = require('@omega.js/devkit/start-program');
const { dispatchTarget } = require('@omega.js/devkit/deploy');
const { dispatchAndFollow } = require('@omega.js/devkit/deploy-dispatch');
const { dryRunLine } = require('@omega.js/devkit/dry-run');
const attachLogFile = require('@omega.js/devkit/attach-log-file');
const { assertBrandVersion } = require('@omega.js/devkit/brand-version');
const { runConsumerHook } = require('@omega.js/devkit/run-consumer-hook');
const { targetNameFromDir } = require('@omega.js/config');
const { ensureTarget } = require('./lib/ensure-target.js');
const { deployPrecheck } = require('./lib/deploy-precheck.js');

// The build+publish command, ONE spelling for both lanes: the scaffolded
// `publish.yml` runs exactly this with `OMEGA_IS_PUBLISH` in its env, and so
// does `--direct` below.
const PUBLISH_COMMAND = 'npm run build';

module.exports = async function (options) {
  options = options || {};
  const { env = process.env } = options;
  const dryRun = options.dryRun;
  const projectDir = process.cwd();

  // The whole verb goes to the target's own deploy log, from its first line: the scaffold,
  // the precheck's refusals and the followed run all land in one file instead
  // of scrollback. Tees STACK, so a brand fan-out's log gets the same lines.
  attachLogFile(path.join(projectDir, 'logs', 'deploy.log'), { env });

  // The production config is read here first, on every lane, a dry run
  // included: a config the check refuses stops here, before the scaffold writes,
  // the hook runs or a secret is sent.
  const config = build.getConfig({ env });

  // The local scaffold: idempotent, offline, and quiet on a converged target.
  await ensureTarget({ projectDir, log: (line) => logger.log(line), warn: (line) => logger.warn(line), env });

  // The brand's ONE version: refused before the precheck, because a target that
  // drifted from the brand root must not push its secrets and dispatch a build
  // of the wrong number. A read, so `--direct` and `--dry-run` reach it too.
  assertBrandVersion({ dir: projectDir });

  // The consumer's pre-deploy hook, on BOTH lanes and before anything is
  // published, through devkit's one hook runner. A dry run skips it, because
  // a hook may act on the world and a dry run promises to send nothing.
  if (dryRun) {
    logger.log(dryRunLine('run the hook deploy/pre, if the brand has one'));
  } else {
    // The one ctx shape every OMEGA hook takes, `{ build, projectRoot, mode }`,
    // and a deploy's mode is PRODUCTION: what it is about to publish is a release.
    await runConsumerHook('deploy/pre', { build, projectRoot: projectDir, mode: 'production' });
  }

  // The direct lane returns BEFORE the precheck, which belongs to the CI lane:
  // a local deploy must never push this target's store credentials into Actions
  // secrets on the way past.
  if (options.direct) {
    return deployDirect({ dryRun, exec: options.exec, env });
  }

  // The NETWORK half, as a precheck: the CI lane needs the remote side right
  // (its secrets). A DRY RUN runs it too: every step is
  // a read or a plan under `dryRun`, so the preview is the real one.
  await deployPrecheck({ projectDir, options, logger, dryRun, env });

  // The ONE dispatch address helper:
  // the repo the brand's CONFIG names (never the git remote, which inside a
  // brand nested in another repo is the enclosing one), and the workflow the
  // target's scaffold actually composed at the brand root.
  const { owner, repo, workflow } = dispatchTarget({
    projectRoot: process.cwd(),
    config,
    workflow: 'publish.yml',
  });

  // One lane for every target, resolved by the executor from the brand (`dir`):
  // docs/shared/deploys.md.
  await dispatchAndFollow({
    type: 'extension',
    does: 'CI builds, publishes to stores, and attaches the zip to a GitHub release.',
    workflow,
    owner,
    repo,
    dir: process.cwd(),
    snapshot: options.snapshot,
    dryRun,
    logger,
    env,
  });
};

/**
 * The direct lane, asked for by a human (`--direct`): build + store-publish from
 * THIS machine, with whatever frameworks are linked here bundled in.
 * ONE command, the one CI runs, the publish flag in its env as the workflow sets
 * it: the build already ENDS in the publish task (`gulp/main.js`'s
 * `exports.build`), and a second run of it publishes the version twice.
 * @param {object} [options]
 * @param {boolean} [options.dryRun] - Print what would run, run nothing.
 * @param {object} [options.env] - The environment the command runs in, the publish flag over it (default: process.env).
 * @param {function} [options.exec] - Injectable shell (tests).
 * @returns {Promise<void>}
 */
async function deployDirect(options) {
  options = options || {};
  const { env = process.env } = options;
  const exec = options.exec || runPublish;
  const dir = process.cwd();

  if (options.dryRun) {
    return logger.log(dryRunLine(`run ${PUBLISH_COMMAND} with OMEGA_IS_PUBLISH=true on this computer (local build + store publish)`));
  }

  logger.log('Building + publishing LOCALLY (store credentials must be available in this shell)...');
  const end = await exec(PUBLISH_COMMAND, { stdio: 'inherit', env: { ...env, OMEGA_IS_PUBLISH: 'true' } });
  require('@omega.js/devkit/deploy-record').recordDeploy({ dir, target: targetNameFromDir(dir) || 'extension', detail: { method: 'direct' } });
  if (end?.stopped) throw stopError(end.stopped);

  return logger.log('Deployed from the LOCAL build.');
}

/**
 * The build and publish as one publish step: a stop during it lets an upload under way finish, and
 * the publish task, which asks first, sends nothing once the stop came ahead of it.
 * @param {string} command - The command line.
 * @param {object} options - spawn's options.
 * @returns {Promise<{code: number, stopped: string|null}>} startProgram's end, for one that published.
 * @throws {Error} assertEnded's, for one that did not.
 */
async function runPublish(command, options) {
  const end = await startProgram(command, [], { ...options, shell: true, finishes: true }).closed;
  if (end.code !== 0) assertEnded(command, end);
  return end;
}

module.exports.deployDirect = deployDirect;
