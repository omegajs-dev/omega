/**
 * `omega snapshot` at a linked brand's root: send the packed omega of the commit checked out to the
 * branch its checks on GitHub install it from. The pre-push hook starts it ahead of a push, and a
 * person does where there is no hook. It packs and pushes as a deploy does (devkit's
 * `snapshotBrand`), and compares or writes no workflow file. `--dry-run` makes the same checks and
 * names what would go.
 * The contract: docs/shared/deploys.md § The push checks of a linked brand.
 */
const path = require('node:path');
const chalk = require('chalk').default;

const { loadConfig, loadEnv } = require('@omega.js/config');
const attachLogFile = require('@omega.js/devkit/attach-log-file');
const { CHECKS_REF, NO_TOKEN, checksMessage, dispatchRepo, findLocalSpecs, resolveDeployLane, resolveToken, snapshotBrand } = require('@omega.js/devkit/deploy');
const { defaultBranchOf } = require('@omega.js/devkit/deploy-snapshot');
const { dryRunLine } = require('@omega.js/devkit/dry-run');
const { fetchUntilStop, gitData, shortSha } = require('@omega.js/devkit/github-api');
const { assertOriginMatches } = require('@omega.js/devkit/git-remote');
const Logger = require('@omega.js/devkit/logger');
const { runGit, underOwnPush } = require('@omega.js/devkit/push-folder');
const { hearStop } = require('@omega.js/devkit/stop-signals');
const { resolveBrandRoot } = require('../lib/brand.js');

// A push waits for this command, so whatever hangs in it ends here
const SNAPSHOT_LIMIT_MS = 300000;
// How long the run then has to end by itself: the programs it started, or the last of its push
const LAST_WAIT_MS = 30000;

const logger = new Logger('snapshot');

/** Has this repo a commit on GitHub? An empty one still names a default branch. */
async function hasCommit(repo) {
  const branch = await defaultBranchOf(repo);
  return branch !== null && await gitData(repo).refHead(branch) !== null;
}

/**
 * Send the snapshot, the brand's own address and sign-in read as a deploy reads them.
 * @param {object} lane - The brand's lane: linked, and its own repo.
 * @param {object} options - `dryRun`, to refuse what a real run would and else name what it would send, `stop`,
 *   the run's hearStop, and `env`, the run's environment.
 * @returns {Promise<void>}
 * @throws {Error} The refusal, or what failed: nothing was sent, and the brand's files are as they were.
 */
async function sendSnapshot(lane, { dryRun, stop, env }) {
  const { brandRoot } = lane;
  loadEnv(brandRoot, { environment: 'production', env });
  const { config } = loadConfig(brandRoot, null, { environment: 'production', record: !dryRun, env });
  assertOriginMatches({ dir: brandRoot, config, env });

  const { owner, repo } = dispatchRepo(config);
  const token = resolveToken({ env });
  if (!token) throw new Error(NO_TOKEN);

  // GitHub makes the first branch it receives the default one, and that must be the brand's own
  if (!await hasCommit({ owner, repo, token, fetchFn: fetchUntilStop(stop) })) {
    throw new Error(`${owner}/${repo} has no commit on GitHub yet, so no packed omega was sent. After the first push, run: npx omega snapshot.`);
  }

  const commit = runGit(['rev-parse', 'HEAD'], { cwd: brandRoot, env });
  const what = `the packed omega of ${shortSha(commit)} to ${owner}/${repo}#${CHECKS_REF}, for its checks`;
  if (!dryRun) logger.log(`Sending ${what}`);
  await snapshotBrand({ lane, owner, repo, ref: CHECKS_REF, token, message: checksMessage(commit), packedOnly: true, dryRun, stop, logger, env });
  if (dryRun) logger.log(dryRunLine(`send ${what}`));
}

/** Say that the limit ended the run. */
function sayOver() {
  console.error(chalk.red(`✗ The snapshot took over ${SNAPSHOT_LIMIT_MS / 60000} minutes, so omega ended it. The brand's files are back.`));
}

/**
 * Ask the run to stop once its time is up, as a stop signal asks it. A second ask, LAST_WAIT_MS later or
 * for a run that heard one already, ends the process at once, whatever it still waits on, and the
 * brand's files go back at that exit.
 * @param {object} stop - The run's hearStop.
 * @returns {{ over: function(): boolean, clear: function(): void }} Whether the time is up, and the end of the watch.
 */
function startLimit(stop) {
  // Handed to the listeners of the signal: one sent to itself would end the process at once on Windows
  const ask = () => process.emit('SIGTERM', 'SIGTERM');

  let isEnded = false;
  const endNow = () => {
    isEnded = true;
    ask();
  };
  // What puts the files back at an exit is put ahead of this one later on, and the log file closes after it
  const sayAtExit = () => {
    if (isEnded) sayOver();
  };
  process.prependListener('exit', sayAtExit);

  let last = null;
  const limit = setTimeout(() => {
    if (stop.ask() !== null) return endNow();
    last = setTimeout(endNow, LAST_WAIT_MS);
    ask();
  }, SNAPSHOT_LIMIT_MS);

  return {
    over: () => last !== null,
    clear: () => {
      [limit, last].forEach((timer) => clearTimeout(timer));
      process.off('exit', sayAtExit);
    },
  };
}

module.exports = async ({ dryRun = false, env = process.env } = {}) => {
  // The brand's own pre-push hook started this under the push of another run of omega's: that one sends it
  if (underOwnPush({ env })) return;

  const brandRoot = resolveBrandRoot(process.cwd());
  if (!brandRoot) {
    console.error(chalk.red('✗ Not inside a brand monorepo (no config/omega.json5 up the tree): run `omega snapshot` at the brand root.'));
    return 1;
  }

  // Another program's push may show nothing of what its hook prints
  attachLogFile(path.join(brandRoot, 'logs', 'snapshot.log'), { env });

  if (findLocalSpecs({ dir: brandRoot }).length === 0) {
    logger.log('This brand takes omega from the registry, as its checks do: nothing to send.');
    return;
  }

  const stop = hearStop();
  const limit = startLimit(stop);

  try {
    const lane = resolveDeployLane({ dir: brandRoot, env });
    if (lane.nested) {
      logger.log('This brand sits inside another repo, whose pushes check no brand: nothing to send.');
      return;
    }
    await sendSnapshot(lane, { dryRun, stop, env });
  } catch (error) {
    // A stop lets the push under way go on to its end, and what landed is there for the check
    if (error.finished) logger.log('The packed omega was sent: its push had begun, and it went through.');
    if (error.stopped && !limit.over()) throw error;
    if (error.finished) return;

    if (error.stopped) sayOver();
    else console.error(chalk.red(`✗ ${error.message}`));
    return 1;
  } finally {
    limit.clear();
    stop.unhear();
  }
};

module.exports.SNAPSHOT_LIMIT_MS = SNAPSHOT_LIMIT_MS;
