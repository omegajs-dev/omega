/**
 * `omega deploy` at a brand root: the publish, fanned out over the targets.
 *
 * The order is the contract: every chosen target's config passes the check, a backend
 * that would close its API is refused, the brand inputs reach the targets, every target
 * scaffolds its workflow, ONE snapshot carries them all, the backend deploys alone, then the rest.
 * A failing backend stops the run unless --continue-on-error; a failing sibling
 * stops nobody, and the run exits 1. A backend's first deploy ends with the admin
 * accounts, which the live backend alone can make. The flags and each target's
 * lane: docs/shared/deploys.md § The brand-root fan-out.
 */
const path = require('node:path');
const chalk = require('chalk').default;
const { listActionsSecrets } = require('@omega.js/devkit/actions-secrets');
const attachLogFile = require('@omega.js/devkit/attach-log-file');
const { readDeployRecord } = require('@omega.js/devkit/deploy-record');
const { resolveDeployLane, dispatchRepo, resolveToken, deliverLane } = require('@omega.js/devkit/deploy');
const { dryRunLine } = require('@omega.js/devkit/dry-run');
const { shortSha } = require('@omega.js/devkit/github-api');
const { signalExitCode, hearStop } = require('@omega.js/devkit/stop-signals');
const { loadConfig, assertValidConfig, composeTargetEnv, loadEnv, resolvedBrandHost, sourceRepo } = require('@omega.js/config');
const { EDGE_KEY, enforcesEdgeKey, edgeKeys } = require('@omega.js/config/edge-key');

const { runManage } = require('../manage.js');
const { resolveBrandRoot, discoverTargets, loadBrand } = require('../lib/brand.js');
const { firstLine } = require('../lib/change.js');
const { resolveTargetRun, resolveTargetScaffold, resolveTargetAddressCheck } = require('../lib/framework-bin.js');
const { runCommand } = require('../lib/run-command.js');
const { finishWith } = require('../lib/run-gates.js');
const { targetEnv } = require('../lib/target-env.js');
const { PICKER_FLAG, assertPickerFlags, selectTargets, buildForwardedFlags } = require('../lib/target-selection.js');
const { deleteAtGitHub, outOfTheBrand, readKeySent } = require('../services/edge/lib/edge-rule.js');
const { isNothingLive } = require('../services/edge/lib/live-key.js');

/**
 * Stop on a website that has two files with one address, by the check of its own framework.
 *
 * @param {object} entry - The website's discoverTargets entry.
 * @param {object} options - `env`, the run's environment.
 * @throws {Error} Naming the files, or why the framework could not be asked.
 */
function refuseSharedAddresses(entry, { env }) {
  const run = resolveTargetAddressCheck(entry);
  if (run.kind === 'error') throw new Error(run.detail);

  run.refuseSharedAddresses(entry.path, { env });
}

/**
 * The first chosen target whose production config does not load, or is refused by the
 * checks its own deploy starts with. Left out: a custom target, which has no config of
 * omega's, and a backend on a shared cloud project, whose deploy steps aside.
 *
 * @param {object[]} selected - The chosen discoverTargets entries, in run order.
 * @param {object} options - Options.
 * @param {object} options.env - The run's environment.
 * @returns {{ name: string, message: string }|null} The target and why, or null when every one passes.
 */
function refusedTarget(selected, { env }) {
  for (const entry of selected) {
    if (entry.custom) continue;

    try {
      // Only a read, so no line in the machine registry either
      const { config, errors } = loadConfig(entry.path, entry.target, { environment: 'production', record: false, env });
      if (entry.target === 'backend' && config.cloud?.shared === true) continue;

      assertValidConfig(errors);
      if (entry.target === 'web') refuseSharedAddresses(entry, { env });
    } catch (error) {
      return { name: entry.name, message: error.message };
    }
  }

  return null;
}

/**
 * Why a deploy that takes the edge key of the `.env` along would close the API: the backend turns
 * away whoever brings none, while Cloudflare sends none of the line's values. A question
 * Cloudflare does not answer costs one warning, and so does an API that nobody reaches yet.
 *
 * @param {object} config - The backend's production config.
 * @param {string[]} keys - The values of the line.
 * @param {object} options - `name`, the target's, `env`, the one `omega manage` would read, and
 *   `fetch`, what asks the live backend.
 * @returns {Promise<string|null>} Null when the deploy goes on.
 */
async function closedByKey(config, keys, { name, env, fetch }) {
  const host = `api.${resolvedBrandHost(config)}`;

  let answer;
  try {
    answer = await readKeySent(config, keys, { env });
  } catch (error) {
    console.warn(chalk.yellow(`⚠ ${name}: could not ask Cloudflare whether it sends the API a key of ${EDGE_KEY} (${error.cause?.code || firstLine(error)}), so the deploy goes on without knowing`));
    return null;
  }

  const { sent, behind, fault } = answer;
  if (sent) return null;

  if (!behind && await isNothingLive({ brandConfig: config, options: { env, fetch } })) {
    console.warn(chalk.yellow(`⚠ ${name}: nothing is live yet, so the deploy goes on, but the API answers nobody until npx omega manage has put ${host} behind Cloudflare`));
    return null;
  }

  const closes = `This deploy would close the API to everybody: Cloudflare does not send ${host} a key of ${EDGE_KEY}`;
  return fault
    ? `${closes}, since ${fault.why}. ${fault.how}, run npx omega manage, then deploy again. To deploy before that, take ${EDGE_KEY} ${outOfTheBrand(config)}`
    : `${closes}. Run npx omega manage, then deploy again`;
}

/**
 * Why a deploy on GitHub's machines would take an edge key along that this computer does not
 * have, and so cannot be asked about: the runner reads the copy among the repo's secrets.
 *
 * @param {object} config - The backend's production config.
 * @param {object} options - `env`, the environment `omega manage` would read.
 * @returns {string|null} Null when GitHub holds none, or does not say.
 */
function unseenKey(config, { env }) {
  const repo = sourceRepo(config);
  if (!repo) return null;

  let names;
  try {
    names = listActionsSecrets({ repo: repo.slug, env });
  } catch {
    // The delivery and the secrets step name each fault of gh themselves
    return null;
  }

  return names.includes(EDGE_KEY)
    ? `This .env lacks the ${EDGE_KEY} that GitHub holds for ${repo.slug}. Run npx omega manage, which brings it, then deploy again. For a brand that is to have no key: ${deleteAtGitHub(config)}`
    : null;
}

/**
 * The first chosen backend whose deploy would close its API, or could without a word.
 *
 * @param {object[]} selected - The chosen discoverTargets entries, their configs checked.
 * @param {object} options - Options.
 * @param {string} options.brandRoot - The brand root being deployed.
 * @param {object} options.env - The run's environment.
 * @param {boolean} [options.direct] - Whether this machine publishes itself.
 * @param {Function} [options.fetch] - What asks the live backend.
 * @returns {Promise<{ name: string, message: string }|null>} As refusedTarget answers.
 */
async function closingTarget(selected, { brandRoot, env, direct, fetch }) {
  for (const entry of selected.filter(({ target }) => target === 'backend')) {
    const { name, path: targetDir, target } = entry;
    const { config } = loadConfig(targetDir, target, { environment: 'production', record: false, env });

    // This one alone: a server of the brand's own closes nothing, whatever stands beside it
    if (!enforcesEdgeKey(config, [entry])) continue;

    const { values } = composeTargetEnv({ targetDir, target, environment: 'production', env });
    const keys = edgeKeys(values[EDGE_KEY]);

    // The tokens as `omega manage` finds them, on a copy: `env` is still the shell's own here
    const ownEnv = { ...env };
    loadEnv(brandRoot, { environment: 'production', env: ownEnv });

    let message = null;
    if (keys.length > 0) {
      message = await closedByKey(config, keys, { name, env: ownEnv, fetch });
    } else if (!direct) {
      message = unseenKey(config, { env: ownEnv });
    }
    if (message) return { name, message };
  }

  return null;
}

/**
 * The run's ONE delivery: devkit's `deliverLane`, once for the whole fan-out.
 * Every target verb of this run dispatches against the sha it returns.
 *
 * @param {object} options - Options.
 * @param {string} options.brandRoot - The brand root being deployed.
 * @param {string} options.dir - A selected target's dir, where the lane resolution starts.
 * @param {object} options.stop - The run's hearStop.
 * @param {object} options.env - The run's environment.
 * @returns {Promise<{ lane: object, sha: string|null }>} The lane taken, and the
 *   snapshot's sha (null when the brand has no repo to snapshot).
 */
async function deliverRunLane({ brandRoot, dir, stop, env }) {
  const lane = resolveDeployLane({ dir, env });
  const logger = { log: (line) => console.log(chalk.dim(`  ${line}`)) };

  // The address is the BRAND's repo, read for PRODUCTION: this machine's own
  // environment would push at whatever repo a `development` overlay names. A
  // brand outside git delivers nothing, so it needs no address and no token.
  const snapshot = lane.mode === 'snapshot';
  const { owner, repo } = snapshot ? dispatchRepo(loadBrand(brandRoot, { environment: 'production', env }).config) : {};

  const { sha } = await deliverLane({
    lane,
    owner,
    repo,
    ref: lane.ref,
    token: snapshot ? resolveToken({ env }) : undefined,
    stop,
    logger,
    env,
  });

  if (sha) {
    console.log(chalk.dim(`  Snapshot pushed: ${owner}/${repo} ${lane.ref} @ ${shortSha(sha)}`));
  }

  return { lane, sha };
}

module.exports = async (options = {}) => {
  assertPickerFlags(options);

  const { env = process.env } = options;
  const brandRoot = resolveBrandRoot(process.cwd());
  if (!brandRoot) {
    console.error(chalk.red(`✗ Not inside a brand monorepo (no config/omega.json5 up the tree): run it at a brand root, with --${PICKER_FLAG}=<name> to pick targets.`));
    return 1;
  }

  // Tee the whole fan-out — delivery lane included — to
  // <brandRoot>/logs/deploy.log: the publish verdict on disk. Only the
  // backend keeps its own dist/deploy.log; this file is the one full record.
  attachLogFile(path.join(brandRoot, 'logs', 'deploy.log'), { env });

  // PRODUCTION, like every config this command judges: a deploy is that lane
  const targets = discoverTargets(brandRoot, { env, environment: 'production' }).filter((entry) => entry.target || entry.custom);
  const { selected } = selectTargets({ targets, target: options[PICKER_FLAG] });

  if (selected.length === 0) {
    // Only an empty brand reaches here: a picker token that named nothing
    // already stopped the run in the selector.
    console.error(chalk.red('✗ This brand has no targets under targets/: nothing deployed.'));
    return 1;
  }

  const forwarded = buildForwardedFlags(options);
  const continueOnError = !!options.continueOnError;
  const dryRun = !!options.dryRun;

  console.log(chalk.bold(`\nOMEGA brand deploy: ${path.basename(brandRoot)} ${chalk.dim(`(${selected.map((entry) => entry.name).join(' → ')})`)}`));

  // ─── Every chosen target's config, before anything is written ──────────────
  // The backend deploys first and alone, so it would be live before the website
  // or an app refused its own config, or the website two files with one address.
  const refused = refusedTarget(selected, { env }) || await closingTarget(selected, { brandRoot, env, direct: options.direct, fetch: options.fetch });
  if (refused) {
    console.error(chalk.red(`\n✗ ${refused.name}: ${refused.message}`));
    console.error(chalk.red('Nothing was pushed and nothing deployed.'));
    return 1;
  }

  // ─── Delivery lane, once, before the fan-out ───────────────────────────────
  // A publish must not ship stale brand inputs. The lane is asked for BY NAME,
  // so its service list is always config.js's BOOT_SERVICES, never a copy.
  console.log(chalk.cyan(`\n─── delivery lane ${chalk.dim('(brand inputs → targets)')} ───`));
  // The shell as it was before the lane loads the brand's .env into `env`: what
  // targetEnv starts every target's deploy from.
  const shell = { ...env };
  const delivery = await runManage(brandRoot, { lane: 'boot', dryRun, env });
  if (delivery.hasErrors) {
    console.error(chalk.red('\n✗ The delivery lane reported errors, so nothing deployed (fix them above, then deploy again).'));
    return 1;
  }

  // ─── Scaffold every selected target, before the delivery ──────────────────
  // The scaffold composes a target's workflow into the brand root, so it must
  // run before the snapshot: later, a target's FIRST deploy would find no
  // workflow on the mirror. Each target verb scaffolds again, idempotently.
  console.log(chalk.cyan(`\n─── scaffold ${chalk.dim('(targets → brand root)')} ───`));
  for (const entry of selected) {
    const run = resolveTargetScaffold(entry);

    // A custom target has no framework scaffold: not a failure, and no reason
    // to hold up the push.
    if (run.kind === 'skip') {
      console.log(chalk.dim(`⊘ ${entry.name}: ${run.detail}`));
      continue;
    }

    // A dry run scaffolds for real: every verb does, and the scaffold writes
    // nothing a deploy would not have written anyway.
    let result;
    try {
      if (run.kind === 'error') throw new Error(run.detail);

      result = await run.ensureTarget({
        projectDir: entry.path,
        log: (line) => console.log(chalk.dim(`  [${entry.name}] ${line}`)),
        warn: (line) => console.warn(chalk.yellow(`  [${entry.name}] ${line}`)),
        env,
      });
    } catch (error) {
      if (error.stopped) throw error;
      console.error(chalk.red(`\n✗ ${entry.name} scaffold failed (${error.message}): nothing was pushed and nothing deployed.`));
      return 1;
    }

    // The ensure prints what it healed, so a run that healed something has said
    // it already; a run that changed nothing would otherwise print nothing.
    if (result.written.length + result.merged.length + result.changed.length === 0) {
      console.log(chalk.dim(`  [${entry.name}] scaffold up to date`));
    }
  }

  // One stop for the delivery and every target's deploy: each ends, or finishes what it is publishing, and no other starts
  const stop = hearStop();
  const stopCode = () => (stop.ask() === null ? null : signalExitCode(stop.ask().signal));

  // ─── The run's ONE delivery, before any target ─────────────────────────
  // A dry run and a --direct run both deliver nothing: the first promises to
  // send nothing at all, and the second publishes from this machine without
  // ever dispatching, so neither has code to carry to GitHub for the targets.
  const runDelivery = dryRun || options.direct
    ? { lane: null, sha: null }
    : await deliverRunLane({ brandRoot, dir: selected[0].path, stop, env }).catch((error) => {
      stop.unhear();
      throw error;
    });

  const targetFlags = [...forwarded];
  if (runDelivery.sha) {
    // `--snapshot=<sha>` tells each target verb the push is done: without it
    // every target would push its own snapshot to `omega-deploy` while its
    // siblings dispatch against that branch. Nobody types it.
    targetFlags.push(`--snapshot=${runDelivery.sha}`);
  }

  // Read before a deploy writes one: the backends this computer never deployed. A deploy is
  // recorded once it has ended well, so one with a record afterwards is live since this run
  const hasRecord = (entry) => Boolean(readDeployRecord({ dir: brandRoot, target: entry.name }));
  const undeployed = dryRun ? [] : selected.filter((entry) => entry.target === 'backend' && !hasRecord(entry));
  const isFirstDeploy = () => undeployed.some(hasRecord);

  // The exit code of a stopped run, which never reaches the admin accounts below
  const endOnStop = () => {
    if (isFirstDeploy()) console.log(chalk.yellow(`\n⚠ The admin accounts are not made yet: ${finishWith('account')}`));
    return stopCode();
  };

  // ─── Execute: backend alone, then the rest together ────────────────────
  const summary = [];
  let failed = false;

  /**
   * Run one target's deploy and report what it did. A prefixed run pipes the
   * child's output behind `[<target>] `, which is how the concurrent group
   * stays readable.
   *
   * @param {object} entry - The discovered target.
   * @param {boolean} prefixed - Whether this run is part of the group.
   * @returns {Promise<object>} its summary row, flagged `skipped` when it stepped aside
   */
  const runTarget = async (entry, prefixed) => {
    const label = `[${selected.indexOf(entry) + 1}/${selected.length}] ${entry.name}`;
    const run = resolveTargetRun(entry, 'deploy', targetFlags, { dryRun });

    // A custom target that declares no deploy script steps aside loudly —
    // there is nothing to publish and nothing broken
    if (run.kind === 'skip') {
      console.log(chalk.dim(`\n⊘ ${label}: ${run.detail}, skipped`));
      return { name: entry.name, ok: true, skipped: true, detail: run.detail };
    }

    // Its script cannot be handed --dry-run, so the dry run stops at the plan
    if (run.kind === 'plan') {
      console.log(chalk.dim(`\n⊘ ${label}: ${dryRunLine(run.what)}`));
      return { name: entry.name, ok: true, skipped: true, detail: run.detail };
    }

    if (run.kind === 'error') {
      console.log(chalk.red(`\n✗ ${label}: ${run.detail}`));
      return { name: entry.name, ok: false, detail: run.detail };
    }

    console.log(chalk.cyan(`${`\n─── ${label} ${chalk.dim(`(${run.framework || 'custom'})`)}: ${run.label}`.trimEnd()} ───`));
    const result = await runCommand(run.command, run.args, entry.path, undefined, { stop, env: targetEnv(entry, 'deploy', { shell }), ...(prefixed ? { prefix: entry.name } : {}) });

    return { name: entry.name, ok: result.success, detail: result.error };
  };

  // The API goes live before the surfaces that call it, and a broken one is no
  // base for them: a failing backend stops the run before the group.
  const gate = selected.filter((entry) => entry.target === 'backend');
  const group = selected.filter((entry) => entry.target !== 'backend');
  let stopped = false;

  try {
    for (const entry of gate) {
      const record = await runTarget(entry, false);
      if (stopCode() !== null) return endOnStop();
      summary.push(record);
      if (!record.ok) {
        failed = true;
        if (!continueOnError) {
          console.error(chalk.red(`\n✗ ${entry.name} deploy failed: stopping before the rest (the surfaces point at this API; --continue-on-error overrides)`));
          stopped = true;
          break;
        }
      }
    }

    // Web, desktop, extension and any custom target depend on nothing but the
    // backend, so they publish TOGETHER, each line of their output behind
    // the name of the target it came from. Every one of them runs to completion:
    // a sibling's failure never leaves another target half published.
    if (!stopped && group.length > 0) {
      console.log(chalk.cyan(`\n─── ${group.length > 1 ? `${group.map((entry) => entry.name).join(', ')} deploy together` : `${group[0].name} deploys`} ───`));
      const records = await Promise.all(group.map((entry) => runTarget(entry, true)));
      if (stopCode() !== null) return endOnStop();

      for (const record of records) {
        summary.push(record);
        if (!record.ok) failed = true;
      }

      const fell = records.filter((record) => !record.ok).map((record) => record.name);
      if (fell.length > 0) {
        console.error(chalk.red(`\n✗ ${fell.join(', ')} failed: every other target of the group still ran to the end`));
      }
    }
  } finally {
    stop.unhear();
  }

  // ─── The admin accounts, once the first backend is live ────────────────────
  // The `omega manage` before it could not make them, and nobody has to run it again. A
  // backend that failed, or stepped aside, has left no record.
  if (isFirstDeploy()) {
    console.log(chalk.cyan(`\n─── admin accounts ${chalk.dim('(the first deploy of the backend)')} ───`));
    const accounts = await runManage(brandRoot, { service: 'account', env });
    if (accounts.hasErrors) {
      failed = true;
      summary.push({ name: 'admin accounts', ok: false, detail: finishWith('account') });
    }
  }

  // ─── Summary + aggregate exit ──────────────────────────────────────────────
  console.log(chalk.bold('\nDeploy summary'));
  for (const entry of summary) {
    if (entry.skipped) {
      console.log(chalk.dim(`  ⊘ ${entry.name}: ${entry.detail}`));
      continue;
    }
    console.log(entry.ok
      ? `  ${chalk.green('✓')} ${entry.name}`
      : `  ${chalk.red('✗')} ${entry.name} ${chalk.dim(`(${entry.detail})`)}`);
  }
  const unattempted = stopped ? selected.length - summary.length : 0;
  if (unattempted > 0) {
    console.log(chalk.dim(`  ⊘ ${unattempted} target${unattempted === 1 ? '' : 's'} not attempted after the failure`));
  }

  if (failed) {
    return 1;
  }
};

// Re-exported for readers that came to the deploy command for them — the one
// home is lib/target-selection.js.
module.exports.selectTargets = selectTargets;
module.exports.buildForwardedFlags = buildForwardedFlags;
