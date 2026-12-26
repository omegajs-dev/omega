/**
 * Deploy executor: the ONE dispatch path for deliberate deploys.
 *
 * Commits never auto-publish: scaffolded workflows carry no push triggers, so
 * publishing is an explicit dispatch of the SAME CI build — from the local
 * CLI (`omega deploy`), a server-side action (the admin post route's
 * content-publish), or any plain HTTP caller. All three converge here: a
 * GitHub REST `workflow_dispatch` call (native fetch, no gh-CLI dependency —
 * Cloud Functions and laptops share the code path; locally the token can
 * still come from `gh auth token`).
 */
const path = require('node:path');
const { execSync } = require('node:child_process');
const jetpack = require('fs-jetpack');

const { findInstallRoot, discoverTargets, frameworkPackagesOf, withHealLock } = require('./local.js');
const { stageLocalPackages, recoverStaged, STAGING_DIR, LOCKFILE } = require('./pack-local.js');
const { assertBrandLockfile } = require('./brand-version.js');
const {
  pushSnapshot,
  pushWorkflowFiles,
  composedWorkflowFiles,
  defaultBranchOf,
  healDefaultBranch,
  waitForWorkflow,
  waitForRef,
} = require('./deploy-snapshot.js');
const { askRemote, runGit } = require('./push-folder.js');
const { hearStop } = require('./stop-signals.js');
const { collectManifests } = require('./workspaces.js');
const { dryRunLine } = require('./dry-run.js');
// NO_TOKEN lives in that leaf, where the push helper reads it too, and is
// re-exported here beside `resolveToken`.
const { API_BASE, NO_TOKEN, ghHeaders, fetchUntilStop, shortSha } = require('./github-api.js');
// The remote-url parse lives in the remote boundary, which the boot prelude
// reads too, and is re-exported here unchanged. The origin gate lives there
// too, beside the one origin read.
const { parseRemoteUrl, assertOriginMatches } = require('./git-remote.js');

// The ONE branch a deploy ever builds from: every brand's snapshot lands here, so
// a brand's real history never carries packed tarballs. Exported, so the backend's
// admin publish never types it.
const SNAPSHOT_REF = 'omega-deploy';
// The branch the push checks of a linked brand install omega from. No deploy reads it.
const CHECKS_REF = 'omega-checks';

/** The message of a check's snapshot. It names the full sha of its commit, and a check takes only its own. */
const checksMessage = (commit) => `chore(checks): snapshot ${commit}`;

/**
 * The repo a CI dispatch addresses: the brand's SOURCE monorepo, from its config.
 * Every framework's deploy verb asks this instead of `resolveRepo` below: a brand
 * nested in another repo would read the ENCLOSING repo off the git remote, where
 * its workflows never are.
 *
 * @param {object} config - Composed omega config for the target being deployed.
 * @returns {{ owner: string, repo: string }} the source repo's owner and bare name
 * @throws {Error} when the config names no repo
 */
function dispatchRepo(config) {
  const { sourceRepo, repoMissing } = require('@omega.js/config');
  const source = sourceRepo(config);

  if (!source) {
    throw new Error(`Could not determine the brand repo to dispatch on. ${repoMissing('source')}`);
  }

  return { owner: source.owner, repo: source.name };
}

/**
 * The whole CI dispatch ADDRESS for a target: the repo above, plus the workflow
 * file the target's scaffold wrote, which carries a per-target name at a brand
 * root (`desktop-build.yml`) and the framework's own name standalone.
 *
 * @param {object} options
 * @param {string} options.projectRoot - The target dir being deployed.
 * @param {object} options.config - Composed omega config for that target.
 * @param {string} options.workflow - The framework's workflow file name (e.g. publish.yml).
 * @returns {{ owner: string, repo: string, workflow: string }} the repo and the workflow to dispatch
 * @throws {Error} when the config names no repo
 */
function dispatchTarget({ projectRoot, config, workflow }) {
  const { composedWorkflowName } = require('./ci-workflows.js');
  const { resolveSeedMode } = require('@omega.js/config');
  const { owner, repo } = dispatchRepo(config);

  return {
    owner,
    repo,
    workflow: composedWorkflowName({
      targetDir: projectRoot,
      brandRoot: resolveSeedMode(projectRoot).brandRoot,
      workflow,
    }),
  };
}

/**
 * Resolve the GitHub repo for a working directory from its origin remote.
 * @param {object} [options]
 * @param {string} [options.cwd] - repo directory (default: process.cwd())
 * @param {string} [options.remote] - remote name (default: origin)
 * @param {function} [options.execFn] - injectable exec (tests)
 * @param {object} [options.env] - the environment git runs in and is found on (default: process.env)
 * @returns {{ owner: string, repo: string }}
 */
function resolveRepo(options = {}) {
  const { env = process.env } = options;
  const execFn = options.execFn || ((cmd, opts) => execSync(cmd, opts).toString());
  const url = execFn(`git config --get remote.${options.remote || 'origin'}.url`, {
    cwd: options.cwd || process.cwd(),
    stdio: ['ignore', 'pipe', 'ignore'],
    env,
  });
  const parsed = parseRemoteUrl(url);
  if (!parsed) {
    throw new Error(`Cannot parse a GitHub repo from remote url: ${String(url).trim() || '(none)'}`);
  }
  return parsed;
}

/**
 * Resolve a GitHub token: GH_TOKEN → GITHUB_TOKEN → `gh auth token`.
 * @param {object} [options]
 * @param {object} [options.env] - the environment that holds one, and that `gh` runs in (default: process.env)
 * @param {function} [options.execFn] - injectable exec (tests)
 * @returns {string|null}
 */
function resolveToken(options = {}) {
  const { env = process.env } = options;
  if (env.GH_TOKEN) return env.GH_TOKEN;
  if (env.GITHUB_TOKEN) return env.GITHUB_TOKEN;

  const execFn = options.execFn || ((cmd, opts) => execSync(cmd, opts).toString());
  try {
    const token = execFn('gh auth token', { stdio: ['ignore', 'pipe', 'ignore'], env }).trim();
    return token || null;
  } catch (e) {
    return null;
  }
}

/**
 * Build a workflow_dispatch plan — the exact REST call a deploy will make.
 * This IS the dry-run output: everything except the send.
 * @param {object} options
 * @param {string} options.owner - repo owner
 * @param {string} options.repo - repo name
 * @param {string} options.workflow - workflow file name (e.g. build.yml)
 * @param {string} [options.ref] - branch/tag to run on (default: main)
 * @param {object} [options.inputs] - workflow_dispatch inputs
 * @returns {{ method: string, url: string, body: object, runsUrl: string }}
 */
function buildDispatch(options) {
  for (const key of ['owner', 'repo', 'workflow']) {
    if (!options[key]) throw new Error(`buildDispatch: missing ${key}`);
  }
  const body = { ref: options.ref || 'main' };
  if (options.inputs && Object.keys(options.inputs).length > 0) body.inputs = options.inputs;

  return {
    method: 'POST',
    url: `${API_BASE}/repos/${options.owner}/${options.repo}/actions/workflows/${options.workflow}/dispatches`,
    body: body,
    runsUrl: `https://github.com/${options.owner}/${options.repo}/actions/workflows/${options.workflow}`,
  };
}

/**
 * Send a dispatch plan to GitHub (204 = accepted).
 * @param {object} plan - buildDispatch() result
 * @param {object} options
 * @param {string} options.token - GitHub token
 * @param {function} [options.fetchFn] - injectable fetch (tests)
 * @returns {Promise<object>} the plan, on success
 */
async function dispatchWorkflow(plan, options = {}) {
  if (!options.token) {
    throw new Error(NO_TOKEN);
  }
  const fetchFn = options.fetchFn || fetch;
  const response = await fetchFn(plan.url, {
    method: plan.method,
    headers: ghHeaders(options.token),
    body: JSON.stringify(plan.body),
  });

  if (response.status !== 204) {
    const text = await response.text().catch(() => '');
    throw new Error(`workflow_dispatch failed (${response.status}): ${text || response.statusText || 'unknown error'}`);
  }
  return plan;
}

/**
 * The LANE half of the two lines a dispatch prints, one spelling for all four
 * verbs: `<mode> lane, ref <ref>`, plus the snapshot sha when the brand root
 * pushed one for this run,
 * so a fan-out's log shows every target dispatching the SAME snapshot.
 *
 * @param {{ mode: string, ref: string }} lane - The resolved lane.
 * @param {string} [snapshot] - The sha the run's snapshot sits at.
 * @returns {string} the parenthesised label, without its parentheses
 */
function laneLabel(lane, snapshot) {
  return `${lane.mode} lane, ref ${lane.ref}${snapshot ? ` @ ${shortSha(snapshot)}` : ''}`;
}

// The things a lane DOES, in one injectable seam (the `steps` shape
// `deploy-precheck` uses): the tests drive the order without a push, a pack or
// a network call, and the defaults are the real modules.
const LANE_STEPS = {
  origin: ({ root, env }) => assertOriginMatches({ dir: root, env }),
  lockfile: assertBrandLockfile,
  defaultBranch: defaultBranchOf,
  heal: healDefaultBranch,
  behind: assertNotBehind,
  workflows: pushWorkflowFiles,
  stage: stageLocalPackages,
  push: pushSnapshot,
  waitRef: waitForRef,
  wait: waitForWorkflow,
};

/**
 * The origin gate, on every lane: a brand whose `origin` names another repo than
 * the source repo its config derives refuses, because every lane acts on the
 * DERIVED repo. A brand outside git has no origin to disagree. Read-only, so the
 * dry run runs it too.
 *
 * @param {object} lane - The resolved lane.
 * @param {object} steps - The lane steps (`origin` is the gate).
 * @param {object} options - `env`, the environment the gate's git runs in.
 * @returns {void}
 * @throws {Error} The drift line, naming `repo.owner`.
 */
function checkLaneOrigin(lane, steps, { env }) {
  steps.origin({ root: lane.brandRoot, env });
}

/**
 * The lockfile gate, where the lane ships the brand's OWN lock: a registry
 * (unlinked) snapshot. A linked lane regenerates its lock in the pack step, and
 * a lane with no snapshot ships nothing, so neither has a lock of its own to
 * check. Read-only, so the dry run runs it too.
 *
 * @param {object} lane - The resolved lane.
 * @param {object} steps - The lane steps (`lockfile` is the gate).
 * @returns {void}
 * @throws {Error} The gate's refusal, naming `omega i live`.
 */
function checkLaneLockfile(lane, steps) {
  if (lane.mode === 'snapshot' && !lane.linked) {
    steps.lockfile({ root: lane.brandRoot });
  }
}

/**
 * Refuse while a file an install resolves by is not in the commit as it stands: the snapshot of
 * a check is named after the commit, so it holds nothing nobody committed.
 * @param {string} root - The brand root, its own repo's toplevel.
 * @param {string[]} files - Its manifests and its lockfile, from the root.
 * @param {object} options - `env`, the environment git runs in.
 * @throws {Error} Naming the first such file: changed, new, or a target's that is gone.
 */
function assertCommitted(root, files, { env }) {
  const git = (...args) => runGit(args, { cwd: root, env });
  const names = (...args) => git(...args).split('\0').filter(Boolean);

  const changed = names('diff', '--name-only', '-z', '--relative', 'HEAD', '--', ...files, ':(glob)targets/*/package.json');
  const held = names('ls-tree', '-r', '--name-only', '-z', 'HEAD', '--', ...files);
  const added = files.filter((file) => !held.includes(file) && jetpack.exists(path.join(root, file)));

  const [file] = [...changed, ...added];
  if (file) {
    throw new Error(`${file} is not committed as it stands, so no packed omega was sent for ${shortSha(git('rev-parse', 'HEAD'))}.`);
  }
}

/**
 * Pack a brand's linked packages, put its files back and push the snapshot, for a deploy and a push
 * check alike. It holds the brand's lock to the end of the push, so two runs never cross on the ref.
 * @param {object} options - `lane`, from resolveDeployLane; `owner`, `repo`, `ref`, `token` and `message`, the snapshot's;
 *   `logger` (silent when omitted), `fetchFn`, `env` and `steps`, as deliverLane takes them.
 * @param {boolean} [options.packedOnly] - Send only what a checkout of the commit lacks: the packed packages, the
 *   manifests, the lockfile and the company layer. It refuses first on a manifest or lockfile nobody committed.
 * @param {boolean} [options.dryRun] - End once it has refused what it refuses: nothing is put back, packed or sent.
 * @param {object} [options.stop] - The run's hearStop: a stop ends the run once the files are back (default: one of its own).
 * @returns {Promise<string|null>} The snapshot's sha, null for a dry run.
 * @throws {Error} The failed step's; stopError's for a stop, `finished` telling a push that landed all the same.
 */
async function snapshotBrand(options) {
  const { lane, owner, repo, ref, token, message, packedOnly = false, dryRun = false, logger, fetchFn, env = process.env } = options;
  const steps = { ...LANE_STEPS, ...(options.steps || {}) };
  const root = lane.brandRoot;
  const log = logger ? (line) => logger.log(line) : undefined;
  const stop = options.stop || hearStop();

  try {
    return await withHealLock(root, async () => {
      // Under the lock and ahead of every read: the staged manifests of a killed run are not the brand's
      if (!dryRun) recoverStaged(root, { log });

      const manifests = packedOnly ? manifestPaths(root) : [];
      if (packedOnly) assertCommitted(root, [...manifests, LOCKFILE], { env });
      if (dryRun) return null;

      const staging = lane.linked ? await steps.stage({ dir: root, log, stop, env, recoverable: true }) : null;

      try {
        return await steps.push({
          brandRoot: root,
          owner,
          repo,
          ref,
          token,
          message,
          packedOnly,
          onTree: staging?.restore,
          stop,
          fetchFn,
          env,
          // What the stage just wrote has to reach the runner, so the push
          // force-adds it past any ignore rule.
          require: staging ? [STAGING_DIR, LOCKFILE, ...manifests] : [],
        });
      } finally {
        // For a push that failed ahead of its tree: after it, this does nothing
        if (staging) await staging.restore();
      }
    }, { mustHold: true, stop, log });
  } catch (error) {
    // A Ctrl+C ends the git at work in this terminal too, and that is no failure of its own
    if (!error.stopped) await stop.throwIfAsked();
    throw error;
  } finally {
    if (!options.stop) stop.unhear();
  }
}

/** The manifests an install of a folder resolves, from its root: its own, and each workspace member's. */
function manifestPaths(root) {
  const manifests = collectManifests(root, jetpack.read(path.join(root, 'package.json'), 'json'));
  return manifests.map(({ file }) => path.relative(root, file).split(path.sep).join('/'));
}

/**
 * The DELIVERY half of a lane: how this brand's code reaches GitHub before the dispatch.
 * A target's `deployViaDispatch` runs it, and the brand-root fan-out runs it ONCE for
 * every target. The step order is load-bearing: both gates come before any write, and the
 * default branch is healed before a workflow file goes to it (docs/shared/deploys.md).
 * @param {object} options - `lane`, what `resolveDeployLane` answered; `owner`, `repo` and `token` (the snapshot lane's),
 *   `message`, `logger` (silent when omitted), `fetchFn` and `steps`, the seams (tests).
 * @param {string} [options.ref] - The ref the snapshot lands on (default: the lane's).
 * @param {object} [options.stop] - The run's hearStop: a stop ends the step under way, and starts no other.
 * @param {object} [options.env] - The environment every step's program runs in (default: process.env).
 * @returns {Promise<{ sha: string|null }>} the snapshot's sha, null on a lane that pushes none
 */
async function deliverLane(options) {
  const { lane, logger, stop, env = process.env } = options;
  const steps = { ...LANE_STEPS, ...(options.steps || {}) };
  const ref = options.ref || lane.ref;
  const fetchFn = fetchUntilStop(stop, options.fetchFn);

  checkLaneOrigin(lane, steps, { env });

  if (lane.mode !== 'snapshot') {
    return { sha: null };
  }

  checkLaneLockfile(lane, steps);

  // Read ONCE, used twice: the branch a behind checkout is measured against, and
  // the branch the composed workflows are pushed to. Null is a repo GitHub does not
  // have yet. A dry run never calls this function, so it reads and heals nothing.
  const current = await steps.defaultBranch({
    owner: options.owner,
    repo: options.repo,
    token: options.token,
    fetchFn,
  });

  // The gh-pages HEAL, on the name just read and before anything is written to
  // it: published output is where the next web deploy's push wipes whatever
  // the compose step put there, so the default branch moves back to main
  // first and the rest of the lane uses the healed name.
  const branch = await steps.heal({
    owner: options.owner,
    repo: options.repo,
    current,
    token: options.token,
    fetchFn,
    logger,
  });

  if (branch) {
    // A NESTED brand's git toplevel is somebody else's repo (this monorepo, for
    // the playground), so there is no checkout of the brand's own repo to be
    // behind: nothing to compare, and nothing to refuse.
    if (!lane.nested) {
      await steps.behind({ cwd: lane.brandRoot, branch, logger, stop, env });
    }

    await steps.workflows({
      brandRoot: lane.brandRoot,
      owner: options.owner,
      repo: options.repo,
      branch,
      token: options.token,
      fetchFn,
      logger,
    });
  } else if (logger) {
    logger.log(`${options.owner}/${options.repo} answered no default branch (a repo nobody has created yet): no workflow compare, and the snapshot push speaks for itself.`);
  }

  if (logger) {
    logger.log(`Snapshotting ${lane.brandRoot} to ${options.owner}/${options.repo}#${ref}${lane.linked ? ' (packing its linked packages)' : ''}`);
  }

  const sha = await snapshotBrand({
    lane,
    owner: options.owner,
    repo: options.repo,
    ref,
    token: options.token,
    message: options.message,
    stop,
    logger,
    fetchFn: options.fetchFn,
    env,
    steps: options.steps,
  });

  // Then the ref itself: GitHub resolves the branch on its side, so a
  // dispatch sent in the same second as the push can still resolve to the
  // PREVIOUS commit and build a tree this deploy never pushed. Both callers get
  // the wait from here, so every target of a run dispatches a settled ref.
  await steps.waitRef({
    owner: options.owner,
    repo: options.repo,
    ref,
    sha,
    token: options.token,
    fetchFn,
    logger,
  });

  return { sha };
}

/**
 * The one deploy path: resolve repo + token, resolve the LANE, carry the code to
 * GitHub the way it says, then dispatch. A dryRun returns the plan instead.
 * @param {object} options - `workflow` (the file name) and its `inputs`; `owner` with `repo`, which skip the
 *   git resolution from `cwd`; `ref` (default: the lane's, else main); `dryRun`; `message`, the snapshot's;
 *   `token`, else resolved from `env`; `env`, as deliverLane's; `logger`; `fetchFn`, `execFn` and `steps` (tests).
 * @param {string} [options.dir] - any dir inside the brand: it turns the lane on. A server-side
 *   dispatch has no working tree, so it names none and only dispatches.
 * @param {string} [options.snapshot] - the sha the CALLER already pushed to the lane's ref: no delivery here
 * @returns {Promise<{ plan: object, dispatched: boolean, lane: object|null, sha: string|null }>} `sha` is what the
 *   deploy dispatched against, null on a lane that pushes none
 */
async function deployViaDispatch(options) {
  const { logger, env = process.env } = options;
  const target = options.owner && options.repo
    ? { owner: options.owner, repo: options.repo }
    : resolveRepo({ cwd: options.cwd, execFn: options.execFn, env });

  const lane = options.dir ? resolveDeployLane({ dir: options.dir, execFn: options.execFn, env }) : null;
  // What this deploy dispatches against, for the line it prints and for the
  // follower's head check: the caller's snapshot when it has one, else
  // whatever the lane's own delivery pushed below.
  let sha = options.snapshot || null;

  // A sha only means something on the lane that pushes one. A brand
  // with no repo snapshots nothing, so a sha claiming to be on its ref is a
  // ref this run never wrote: loud, at the boundary, before a step has run.
  if (options.snapshot && !(lane && lane.mode === 'snapshot')) {
    throw new Error(`--snapshot=${options.snapshot} is the snapshot lane's alone: this deploy takes the ${lane ? `${lane.mode} lane` : 'dispatch-only lane'}, which pushes no snapshot to skip.`);
  }

  const plan = buildDispatch({
    owner: target.owner,
    repo: target.repo,
    workflow: options.workflow,
    ref: options.ref || (lane ? lane.ref : null),
    inputs: options.inputs,
  });

  const steps = { ...LANE_STEPS, ...(options.steps || {}) };

  if (options.dryRun) {
    // The origin and lockfile gates only read, so a dry run refuses what the
    // real run would, as the version gate already does.
    if (lane) {
      checkLaneOrigin(lane, steps, { env });
      checkLaneLockfile(lane, steps);
    }

    // The plan IS the dry run: nothing written to git, the network untouched. The
    // workflow files are read off DISK, where the scaffold has already composed
    // them, so the preview names them without asking GitHub which ones differ.
    if (logger && lane && lane.mode === 'snapshot') {
      const names = composedWorkflowFiles(lane.brandRoot).map((file) => file.name);

      logger.log(names.length
        ? dryRunLine(`compare ${names.join(', ')} with the default branch of ${target.owner}/${target.repo}, and push the ones missing or changed there in one \`chore(ci): compose\` commit (a dry run reads nothing, so which differ is unknown here); the brand folder itself goes to ${plan.body.ref}.`)
        : `No composed workflow in ${lane.brandRoot}/.github/workflows: the default branch would receive nothing, and the brand folder goes to ${plan.body.ref}.`);
    }

    return { plan, dispatched: false, lane, sha };
  }

  const token = options.token || resolveToken({ env, execFn: options.execFn });

  if (lane && lane.mode === 'snapshot' && options.snapshot) {
    // The brand root pushed this run's snapshot ONCE, so the delivery is done: a
    // second one would overwrite the very ref the other targets of this run are
    // dispatching against. Only the wait and the dispatch below are left.
    if (logger) {
      logger.log(`Dispatching against the run's snapshot ${shortSha(options.snapshot)} on ${target.owner}/${target.repo}#${plan.body.ref} (the brand root pushed it once for every target)`);
    }
  } else if (lane) {
    // Whatever this lane delivers, it is delivered in ONE place, so a
    // brand-root fan-out can run the very same delivery once for every target
    // of a run instead of once per target.
    const delivered = await deliverLane({
      lane,
      owner: target.owner,
      repo: target.repo,
      ref: plan.body.ref,
      token,
      message: options.message,
      logger,
      fetchFn: options.fetchFn,
      env,
      steps,
    });

    sha = delivered.sha;
  }

  if (lane) {
    // Both lanes wait the same way: GitHub indexes a workflow it has just
    // received a few seconds late, and a brand's FIRST deploy is exactly the
    // push that carries the composed file. The wait reads the default branch,
    // which is where a dispatch reads the workflow from.
    await steps.wait({
      owner: target.owner,
      repo: target.repo,
      workflow: options.workflow,
      ref: plan.body.ref,
      token,
      fetchFn: options.fetchFn,
      logger,
    });
  }

  await dispatchWorkflow(plan, { token, fetchFn: options.fetchFn });
  return { plan, dispatched: true, lane, sha };
}

/**
 * Find every `file:` @omega.js spec in the brand tree. npm resolves the WHOLE
 * workspace tree on any install, so one linked sibling target breaks a CI install
 * even when the deploying target is clean. `resolveDeployLane` reads it to know
 * whether the snapshot has to carry packed packages.
 * @param {object} [options]
 * @param {string} [options.dir] - Any directory inside the brand (default cwd).
 * @returns {string[]} One line per offender: `<manifest> → <name>: <spec>`.
 */
function findLocalSpecs(options = {}) {
  const brandRoot = findInstallRoot(options.dir || process.cwd());
  const offenders = [];

  for (const targetDir of discoverTargets(brandRoot)) {
    for (const entry of frameworkPackagesOf(targetDir)) {
      if (entry.spec.startsWith('file:')) {
        const manifest = path.relative(brandRoot, path.join(targetDir, 'package.json')) || 'package.json';
        offenders.push(`${manifest} → ${entry.name}: ${entry.spec}`);
      }
    }
  }

  return offenders;
}

/**
 * The LANE a deploy takes: a brand with a git repo SNAPSHOTS its folder to
 * `omega-deploy`; one outside git only dispatches, on what that branch holds.
 * NESTED: the brand root is not its git repo's toplevel, so that repo is somebody
 * else's and the behind check is skipped. LINKED: a `file:` @omega.js spec sits
 * somewhere in the tree, so the packed tarballs travel with the snapshot.
 * @param {object} [options] - `execFn`, the injectable exec (tests), beside:
 * @param {string} [options.dir] - Any directory inside the brand (default cwd).
 * @param {object} [options.env] - The environment git runs in and is found on (default: process.env).
 * @returns {{ mode: string, ref: string, nested: boolean, linked: boolean, repo: boolean, brandRoot: string }}
 *   The lane, plus the brand root every step of it works from.
 */
function resolveDeployLane(options = {}) {
  const { env = process.env } = options;
  const brandRoot = findInstallRoot(options.dir || process.cwd());
  const execFn = options.execFn || ((cmd, opts) => execSync(cmd, opts).toString());
  const git = (command) => {
    try {
      return String(execFn(command, { cwd: brandRoot, stdio: ['ignore', 'pipe', 'ignore'], env })).trim();
    } catch (e) {
      // A brand outside git at all: there is nothing to snapshot and nothing to
      // push, so the lane is the plain one and the deploy speaks for itself.
      return '';
    }
  };

  const toplevel = git('git rev-parse --show-toplevel');
  const repo = Boolean(toplevel);
  const nested = repo && path.resolve(toplevel) !== path.resolve(brandRoot);
  const linked = findLocalSpecs({ dir: brandRoot }).length > 0;

  if (linked && !repo) {
    // A linked brand has to SNAPSHOT (the packed tarballs travel no other way),
    // and a snapshot is built out of a git index, so no repo is no lane. Said
    // by name HERE, because the push would otherwise die a step later on a raw
    // `fatal: not a git repository`.
    throw new Error(`${brandRoot} is not inside a git repo, and a linked brand needs a git repo to snapshot from: \`git init\` the brand, or restore registry versions with \`omega i live\`.`);
  }
  if (!repo) {
    // Nothing to snapshot FROM, and nothing linked that would need to: the
    // deploy is the wait and the dispatch, on whatever the branch already holds.
    return { mode: 'dispatch', ref: SNAPSHOT_REF, nested, linked, repo, brandRoot };
  }

  return { mode: 'snapshot', ref: SNAPSHOT_REF, nested, linked, repo, brandRoot };
}

/**
 * Refuse a deploy from a checkout that is BEHIND the repo's default branch: its
 * snapshot would publish a site without the missing commits, such as a post the
 * admin published. No `origin` remote, or no such branch there yet, is nothing to
 * be behind: both proceed.
 * @param {object} options - `logger` (`log`, silent when omitted), `stop`, the run's hearStop, and `execFn`, runGit's seam (tests), beside:
 * @param {string} options.cwd - The brand root (its own repo's toplevel).
 * @param {string} options.branch - The repo's default branch.
 * @param {object} [options.env] - The environment git runs in and is found on (default: process.env).
 * @returns {Promise<void>}
 * @throws {Error} When `origin/<branch>` is not an ancestor of HEAD; stopError's for a stop.
 */
async function assertNotBehind({ cwd, branch, logger, stop, env = process.env, execFn }) {
  try {
    await askRemote(['fetch', 'origin', branch], { cwd, env }, { stop, execFn });
  } catch (e) {
    if (e.stopped) throw e;

    // ONLY the two answers that really mean there is nothing to compare
    // against. A fetch that failed on the network, the token or the remote's
    // permissions says nothing about this checkout, and proceeding on it would
    // push a stale folder over everything the branch carries.
    if (!/couldn't find remote ref|does not appear to be a git repository|No such remote/i.test(e.message)) {
      throw new Error(`Could not fetch origin/${branch} in ${cwd}, so there is no telling whether this checkout is behind it, and the deploy pushes this checkout as its snapshot over ${SNAPSHOT_REF}. git said: ${e.message.trim()}`);
    }

    if (logger) logger.log(`No origin/${branch} to compare against yet: nothing to be behind.`);
    return;
  }

  try {
    // Exits 0 exactly when the remote branch is already in this history.
    runGit(['merge-base', '--is-ancestor', `origin/${branch}`, 'HEAD'], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] }, execFn);
  } catch (e) {
    throw new Error(`This checkout is behind origin/${branch}, and the deploy pushes it as its snapshot over ${SNAPSHOT_REF}: anything ${branch} carries that you do not (a post the admin published, a sibling's commit) would be deployed away. Run \`git pull\` in ${cwd}, then deploy again.`);
  }
}

module.exports = {
  parseRemoteUrl,
  dispatchRepo,
  dispatchTarget,
  resolveRepo,
  resolveToken,
  NO_TOKEN,
  buildDispatch,
  dispatchWorkflow,
  deployViaDispatch,
  deliverLane,
  snapshotBrand,
  laneLabel,
  findLocalSpecs,
  resolveDeployLane,
  assertNotBehind,
  SNAPSHOT_REF,
  CHECKS_REF,
  checksMessage,
};
