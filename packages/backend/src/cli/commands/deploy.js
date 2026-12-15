/**
 * `omega deploy`. The default dispatches the brand's composed workflow, whose
 * runner runs THIS verb with `--direct`: license verdict, stage, local-package
 * staging, `firebase deploy`, public-invoker IAM. The precheck publishes the
 * target's .env keys as repo Actions secrets, because the runner has no .env to
 * read; `--no-secrets` opts out. The contract: docs/shared/deploys.md.
 */
const BaseCommand = require('./base-command');
const chalk = require('chalk').default;
const powertools = require('node-powertools');
const attachLogFile = require('../utils/attach-log-file');
const { stageLocalPackages } = require('@omega.js/devkit/pack-local');
const { isCI } = require('@omega.js/devkit/ci');
const path = require('path');
const jetpack = require('fs-jetpack');
const { refuseWhenCustom, refuseWhenToolsMissing } = require('../utils/project-type');
const { loadConfig, loadEnv, targetNameFromDir, FUNCTIONS_REGION } = require('@omega.js/config');
const { resolveLicenseStamp } = require('@omega.js/devkit/license');
const { deployViaDispatch, dispatchTarget, laneLabel, resolveToken } = require('@omega.js/devkit/deploy');
const { assertBrandVersion } = require('@omega.js/devkit/brand-version');
const { hearStop } = require('@omega.js/devkit/stop-signals');
const { runProgram, assertEnded } = require('@omega.js/devkit/start-program');
const { spawnShell } = require('../utils/spawn-shell');
const { deployPrecheck } = require('../utils/deploy-precheck');

class DeployCommand extends BaseCommand {
  async execute() {
    const self = this.main;

    // First, so the scaffold, the precheck's refusals and the followed run all
    // land in logs/deploy.log. The direct lane's dist/deploy.log is a second
    // file: the firebase transcript.
    this.attachVerbLog('deploy');

    // Custom-server mode has no Cloud Functions to publish (#584) — refuse
    // before staging, so nothing is written for a deploy that cannot happen.
    if (refuseWhenCustom(self.firebaseProjectPath, 'deploy', { env: this.env })) return 1;

    // The lane's ONE production config read ([#856](https://github.com/Omega-JS-Stack/omega/issues/856)):
    // a deploy IS a production run, so the gate below, the dispatch address and
    // the license verdict all read the same layers, once, instead of each
    // asking again.
    const { config } = loadConfig(self.firebaseProjectPath, 'backend', { environment: 'production', env: this.env });

    // Several brands run on a SHARED cloud project, and a deploy would publish
    // THIS brand's functions and rules over all of them (docs/manager/cloud.md).
    // So the verb skips with exit 0, ahead of the scaffold and the precheck:
    // nothing is written, pushed or dispatched.
    if (config.cloud?.shared === true) {
      this.log(chalk.gray('  Skipping the backend deploy: cloud.shared is true (config/omega.json5 → cloud), and a shared project is never deployed from a brand'));
      return;
    }

    // On every lane, `--direct` included: the scaffold also composes the
    // workflow a dispatch names.
    await this.runEnsureTarget();

    // Before the precheck: a target whose version drifted from the brand root's
    // must not push its secrets and dispatch a build of the wrong number. It
    // only reads, so it runs on every lane, `--dry-run` included.
    assertBrandVersion({ dir: self.firebaseProjectPath });

    return self.argv?.direct ? this.deployDirect(config) : this.dispatchDeploy(config);
  }

  /**
   * The CI lane (the default): deliver the brand to its repo and dispatch the
   * composed backend workflow, which runs `omega deploy --direct` on a runner.
   *
   * @param {object} config - The lane's production config, read once in `execute()`.
   */
  async dispatchDeploy(config) {
    const self = this.main;
    const dryRun = self.argv?.dryRun || self.argv?.['dry-run'];

    // The NETWORK half, as a precheck: the runner has no `.env` and no service
    // account, so the workflow rebuilds both from repo secrets. A DRY RUN runs
    // it too ([#895](https://github.com/Omega-JS-Stack/omega/issues/895)):
    // every step is a read or a plan under `dryRun`, so the preview is real.
    await deployPrecheck({
      projectDir: self.firebaseProjectPath,
      options: self.argv || {},
      logger: { log: (line) => this.log(chalk.gray(`  ${line}`)), warn: (line) => this.logWarning(`  ${line}`), error: (line) => this.logError(`  ${line}`) },
      dryRun,
      env: this.env,
    });

    // The ONE dispatch address helper ([#847](https://github.com/Omega-JS-Stack/omega/issues/847)):
    // the repo the brand's CONFIG names, and the workflow the target's scaffold
    // actually composed at the brand root under a per-target name (#265).
    const { owner, repo, workflow } = dispatchTarget({
      projectRoot: self.firebaseProjectPath,
      // A deploy is a PRODUCTION run, so every config read in the lane is the
      // production one (#856): the address it dispatches to and the artifact
      // the runner stages read the same layers.
      config,
      workflow: 'deploy.yml',
    });
    const logger = { log: (line) => this.log(chalk.gray(`  ${line}`)), warn: (line) => this.logWarning(`  ${line}`) };
    // Read BEFORE the dispatch: it is what tells the follower which run is this
    // one rather than the run before it (#873).
    const since = new Date();
    const { plan, dispatched, lane, sha } = await deployViaDispatch({
      workflow,
      owner,
      repo,
      dir: self.firebaseProjectPath,
      dryRun,
      // The brand root's one snapshot for the whole fan-out, when a brand-root
      // deploy spawned this verb (#901): the push is done, so this run
      // dispatches against that sha instead of pushing over it. Nobody types it.
      snapshot: self.argv?.snapshot,
      logger,
      env: this.env,
    });

    if (!dispatched) {
      this.log(chalk.gray(`  DRY RUN (${laneLabel(lane)}), would send:`));
      this.log(chalk.gray(`    ${plan.method} ${plan.url}`));
      this.log(chalk.gray(`    body: ${JSON.stringify(plan.body)}`));
      return this.log(chalk.gray(`    then watch: ${plan.runsUrl}`));
    }

    require('@omega.js/devkit/deploy-record').recordDeploy({ dir: self.firebaseProjectPath, target: targetNameFromDir(self.firebaseProjectPath) || 'backend', detail: { method: 'dispatch' } });
    this.log(chalk.gray(`  Dispatched ${workflow} (${laneLabel(lane, sha)}): CI deploys this backend.`));
    this.log(chalk.gray(`  Watch: ${plan.runsUrl}`));

    // A red run throws, so the verb's exit code is the run's conclusion and not
    // "the dispatch was accepted". `headSha` checks the run builds the tree this
    // deploy pushed; a brand with no repo has no sha, and the check is off.
    await require('@omega.js/devkit/deploy-follow').followRun({
      owner,
      repo,
      workflow,
      since,
      headSha: sha,
      token: resolveToken({ env: this.env }),
      logger,
    });
  }

  /**
   * The direct lane (`--direct`): the deploy itself, from this machine or from
   * the runner the workflow started. Everything below is unchanged behavior.
   *
   * @param {object} config - The lane's production config, read once in `execute()`.
   */
  async deployDirect(config) {
    const self = this.main;
    const only = self.argv?.only ? ` --only ${self.argv.only}` : '';

    // The plan and nothing else, the same line the other three print (#872).
    if (self.argv?.dryRun || self.argv?.['dry-run']) {
      return this.log(`DRY RUN, would run: firebase deploy${only} (this machine)`);
    }

    if (refuseWhenToolsMissing(self.firebaseProjectPath, 'deploy', ['firebase'], { env: this.env })) return 1;

    const logPath = this.getLogsPath('deploy.log');
    const detachLog = attachLogFile(logPath, { env: this.env });
    let staging = null;
    let functionsDeployed = false;

    // One stop for every step, asked for ahead of each: a step of this process's own ends by itself,
    // and one that blocked it, the stage say, left a stop waiting to be heard
    const stop = hearStop();

    // Opened at the attach, so a refusal anywhere below still takes this layer off.
    try {
      this.log(chalk.gray(`  Logs saving to: ${logPath}\n`));

      // Loaded here because nothing else in the CLI boot does: the license check
      // below reads OMEGA_LICENSE_KEY from this command's environment. Named
      // `production`, so the verdict and the staged dist/.env read one overlay.
      loadEnv(path.join(self.firebaseProjectPath, 'dist'), { environment: 'production', env: this.env });

      // Once per deploy, BEFORE the stage: the verdict rides dist/.env as
      // OMEGA_LICENSE_STATUS (keyless gates the payment provider libraries at
      // runtime). A key that cannot be answered for throws, which stops the
      // deploy rather than shipping the wrong verdict.
      const licenseStatus = (await resolveLicenseStamp({
        // The verdict rides the artifact (dist/.env), so it is asked for against
        // the PRODUCTION config, the same environment the stage below composes
        // both halves of the upload for (#856).
        config,
        production: true,
        env: this.env,
      })).status;
      this.log(chalk.gray(`  License: ${licenseStatus}\n`));
      await stop.throwIfAsked();

      // dist/ is staged output (src/dist pillar): a fresh stage carries the
      // composed config + public/ hosting boilerplate across the upload boundary.
      // The upload is composed for PRODUCTION: base .env + `.env.production`,
      // and no other environment's overlay ever rides along (#586).
      await this.ensureStaged({ environment: 'production', licenseStatus });
      await stop.throwIfAsked();

      // --only above passes through (e.g. `omega deploy --only hosting` deploys
      // hosting on Spark plans where functions would demand Blaze).

      // Local file: dependencies (local-first @omega.js packages) can't be
      // followed by Cloud Build, so stage them into the upload as packed tarballs
      const firebaseJSON = jetpack.read(path.join(self.firebaseProjectPath, 'firebase.json'), 'json') || {};
      const functionsBlock = Array.isArray(firebaseJSON.functions) ? firebaseJSON.functions[0] : firebaseJSON.functions;
      const functionsPath = path.join(self.firebaseProjectPath, functionsBlock?.source || 'dist');
      const deployingFunctions = !self.argv?.only || String(self.argv.only).split(',').some((t) => t.trim().startsWith('functions'));

      // Without an Artifact Registry cleanup policy, firebase deploy EXITS 1
      // after a successful functions deploy, and the post-steps below (public
      // invoker) never run. Ensure it up front.
      if (deployingFunctions) {
        await this.ensureArtifactCleanupPolicy(stop);
        await stop.throwIfAsked();
      }

      staging = deployingFunctions
        ? await stageLocalPackages({ dir: functionsPath, log: (message) => this.log(message), stop, env: this.env })
        : null;

      // The publish step: a stop lets it go on to its end, then the cleanup below runs and nothing further starts
      await stop.throwIfAsked();
      const command = `firebase deploy${only}`;
      const { child, closed } = spawnShell(command, {
        cwd: self.firebaseProjectPath,
        stdio: ['inherit', 'pipe', 'pipe'],
        env: { ...this.env, FORCE_COLOR: '1' },
        finishes: true,
        stop,
      });
      child.stdout.on('data', (data) => process.stdout.write(data));
      child.stderr.on('data', (data) => process.stderr.write(data));
      const end = await closed;

      if (end.code === 0) {
        functionsDeployed = deployingFunctions;
        require('@omega.js/devkit/deploy-record').recordDeploy({ dir: self.firebaseProjectPath, target: targetNameFromDir(self.firebaseProjectPath) || 'backend', detail: { method: 'firebase' } });
      }
      assertEnded(command, end);

      // After successful deploy, ensure HTTP functions are publicly invocable
      await this.ensurePublicInvoker(stop);
      await stop.throwIfAsked();
    } catch (error) {
      // The stop came ahead of the step that makes each function public, or cut it short
      if (error.stopped && functionsDeployed) {
        this.logWarning('  The functions deployed, but the stop came before they were made public: new functions may answer 403 until you run the deploy again.');
      }
      throw error;
    } finally {
      if (staging) {
        await staging.restore();
      }
      detachLog();
      stop.unhear();
    }
  }

  /**
   * Ensure the Artifact Registry cleanup policy exists (old container images
   * auto-delete). Best-effort: on a Spark plan, a disabled API, or a first-ever
   * deploy (no gcf-artifacts repo yet) the deploy goes on without it.
   * @param {object} [stop] - The deploy's hearStop.
   */
  async ensureArtifactCleanupPolicy(stop) {
    try {
      await runProgram('firebase functions:artifacts:setpolicy --force', {
        cwd: this.main.firebaseProjectPath,
        env: this.env,
        stdio: ['ignore', 'pipe', 'pipe'],
        ownGroup: true,
        stop,
      });
      this.log(chalk.gray('  Artifact cleanup policy ensured\n'));
    } catch (e) {
      // Non-fatal — the deploy itself doesn't need the policy
    }
  }

  /**
   * Ensure all HTTP-triggered functions have allUsers as cloudfunctions.invoker.
   *
   * Firebase CLI used to set this automatically but stopped around the Node 10
   * runtime transition. Without it, HTTP requests get a 403 at the IAM level
   * before @omega.js/backend's application-level auth (the omega-admin-key header) can run.
   *
   * Dynamically discovers all deployed functions via gcloud and fixes any
   * HTTP-triggered function missing the allUsers invoker binding.
   * @param {{throwIfAsked: function(): Promise<void>}} [stop] - The deploy's hearStop, so a stopped one fixes no further function.
   */
  async ensurePublicInvoker(stop = { throwIfAsked: async () => {} }) {
    const projectId = this.getProjectId();

    if (!projectId) {
      return;
    }

    // Discover all deployed HTTP-triggered functions
    let httpFunctions;

    try {
      const output = await powertools.execute(
        `gcloud functions list --project ${projectId} --regions ${FUNCTIONS_REGION} --format="json(name,httpsTrigger)"`,
        { log: false, config: { env: this.env } },
      );

      httpFunctions = JSON.parse(output)
        .filter((fn) => fn.httpsTrigger)
        .map((fn) => fn.name.split('/').pop());
    } catch (e) {
      await stop.throwIfAsked();
      // On a laptop this is the ordinary "no gcloud here". On a RUNNER the
      // workflow installed and authenticated gcloud, so a failed listing is a
      // broken deploy, every HTTP function answering 403: the run goes red.
      if (isCI(this.env)) {
        throw new Error(`Could not list HTTP functions to make them publicly invocable (gcloud: ${e.message}). The functions deployed, but every HTTP function answers 403 until an allUsers invoker binding exists.`);
      }
      return;
    }

    if (!httpFunctions.length) {
      return;
    }

    this.log(chalk.gray('\n  Ensuring HTTP functions are publicly invocable...\n'));

    let fixed = 0;
    let ok = 0;

    for (const fnName of httpFunctions) {
      await stop.throwIfAsked();
      try {
        const policyOutput = await powertools.execute(
          `gcloud functions get-iam-policy ${fnName} --project ${projectId} --region ${FUNCTIONS_REGION} --format=json`,
          { log: false, config: { env: this.env } },
        );

        const policy = JSON.parse(policyOutput);
        const hasAllUsers = (policy.bindings || []).some(
          (b) => b.role === 'roles/cloudfunctions.invoker'
            && (b.members || []).includes('allUsers'),
        );

        if (hasAllUsers) {
          ok++;
          continue;
        }

        await powertools.execute(
          `gcloud functions add-iam-policy-binding ${fnName} --project ${projectId} --region ${FUNCTIONS_REGION} --member="allUsers" --role="roles/cloudfunctions.invoker"`,
          { log: false, config: { env: this.env } },
        );

        this.log(`  ${chalk.green('✓')} Set public invoker on ${chalk.cyan(fnName)}`);
        fixed++;
      } catch {
        // Skip silently — function may be in a transient state
      }
    }

    if (fixed > 0) {
      this.log(`  ${chalk.green('✓')} Public invoker: ${ok + fixed} functions accessible (${fixed} just fixed)\n`);
    } else if (ok > 0) {
      this.log(`  ${chalk.green('✓')} Public invoker: ${ok} functions accessible\n`);
    }
  }

  getProjectId() {
    try {
      const firebaserc = jetpack.read(path.join(this.main.firebaseProjectPath, '.firebaserc'), 'json');
      return firebaserc?.projects?.default;
    } catch {
      return null;
    }
  }
}

module.exports = DeployCommand;
