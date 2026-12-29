/**
 * `omega deploy`. The default dispatches the brand's composed workflow, whose
 * runner runs THIS verb with `--direct`: the v1-functions check, the image rule's,
 * license verdict, stage, the pack step, `firebase deploy`. The precheck publishes the
 * target's .env keys as repo Actions secrets, because the runner has no .env to
 * read; `--no-secrets` opts out. The contract: docs/shared/deploys.md.
 */
const BaseCommand = require('./base-command');
const chalk = require('chalk').default;
const attachLogFile = require('../utils/attach-log-file');
const { stageLocalPackages } = require('@omega.js/devkit/pack-local');
const { refusal } = require('@omega.js/devkit/scaffold-guard');
const path = require('path');
const { loadJSON } = require('./setup-tests/helpers');
const { refuseWhenCustom, refuseWhenToolsMissing } = require('../utils/project-type');
const { refuseV1Functions } = require('../utils/v1-functions');
const { deployAccount } = require('../utils/deploy-roles');
const { loadConfig, loadEnv, assertValidConfig, targetNameFromDir } = require('@omega.js/config');
const { EDGE_KEY, wantsEdgeKey } = require('@omega.js/config/edge-key');
const { resolveLicenseStamp } = require('@omega.js/devkit/license');
const { SERVICE_ACCOUNT_FILE } = require('@omega.js/devkit/service-account');
const { dispatchTarget } = require('@omega.js/devkit/deploy');
const { dispatchAndFollow } = require('@omega.js/devkit/deploy-dispatch');
const { dryRunLine } = require('@omega.js/devkit/dry-run');
const { assertBrandVersion } = require('@omega.js/devkit/brand-version');
const { hearStop } = require('@omega.js/devkit/stop-signals');
const { assertEnded } = require('@omega.js/devkit/start-program');
const { sendUntilEvents } = require('../utils/deploy-again');
const { refuseNoImageRule } = require('../utils/image-rule');
const { spawnShell } = require('../utils/spawn-shell');
const { FIREBASE_DISCOVERY } = require('../utils/stack-env.js');
const { deployPrecheck } = require('../utils/deploy-precheck');
const { STAGED_DIR } = require('../utils/stage-functions');

class DeployCommand extends BaseCommand {
  async execute() {
    const self = this.main;

    // First, so the scaffold, the precheck's refusals and the followed run all
    // land in logs/deploy.log. The direct lane's dist/deploy.log is a second
    // file: the firebase transcript.
    this.attachVerbLog('deploy');

    // Custom-server mode has no Cloud Functions to publish: refuse
    // before staging, so nothing is written for a deploy that cannot happen.
    if (refuseWhenCustom(self.firebaseProjectPath, 'deploy', { env: this.env })) return 1;

    // Both lanes run on the project's own .env cascade, never dist/.env: the build
    // leaves OMEGA_LICENSE_KEY out of that file, and a backend used alone has no
    // brand root above dist/ to supply it. Named `production`, like the upload.
    loadEnv(self.firebaseProjectPath, { environment: 'production', env: this.env });

    // The lane's ONE production config read:
    // a deploy IS a production run, so the gate below, the dispatch address and
    // the license verdict all read the same layers, once, instead of each
    // asking again.
    const { config, errors } = loadConfig(self.firebaseProjectPath, 'backend', { environment: 'production', env: this.env });

    // Several brands run on a SHARED cloud project, and a deploy would publish
    // THIS brand's functions and rules over all of them (docs/manager/cloud.md).
    // So the verb skips with exit 0, whatever else the config says: nothing is
    // checked, written, pushed or dispatched.
    if (config.cloud?.shared === true) {
      this.log(chalk.gray('  Skipping the backend deploy: cloud.shared is true (config/omega.json5 → cloud), and a shared project is never deployed from a brand'));
      return;
    }

    // Any finding stops the lane here: a deployed backend only logs it.
    assertValidConfig(errors);

    // On every lane, `--direct` included: the scaffold also composes the
    // workflow a dispatch names.
    await this.runEnsureTarget();

    // Before the precheck: a target whose version drifted from the brand root's
    // must not push its secrets and dispatch a build of the wrong number. It
    // only reads, so it runs on every lane, `--dry-run` included.
    assertBrandVersion({ dir: self.firebaseProjectPath });

    // The deploy goes on without it: the edge service makes the key, and the next one takes it along
    if (!this.env[EDGE_KEY] && wantsEdgeKey(config)) {
      this.logWarning(`  This brand has no ${EDGE_KEY} yet. Run npx omega manage, then deploy again. (A brand whose DNS is not at Cloudflare turns it off with edge.providers.cloudflare.enabled: false in config/omega.json5.)`);
    }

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
    const dryRun = self.argv?.dryRun;

    // The NETWORK half, as a precheck: the runner has no `.env` and no service
    // account, so the workflow rebuilds both from repo secrets. A DRY RUN runs
    // it too:
    // every step is a read or a plan under `dryRun`, so the preview is real.
    await deployPrecheck({
      projectDir: self.firebaseProjectPath,
      options: self.argv || {},
      logger: { log: (line) => this.log(chalk.gray(`  ${line}`)), warn: (line) => this.logWarning(`  ${line}`), error: (line) => this.logError(`  ${line}`) },
      dryRun,
      env: this.env,
    });

    // The ONE dispatch address helper:
    // the repo the brand's CONFIG names, and the workflow the target's scaffold
    // actually composed at the brand root under a per-target name.
    const { owner, repo, workflow } = dispatchTarget({
      projectRoot: self.firebaseProjectPath,
      // A deploy is a PRODUCTION run, so every config read in the lane is the
      // production one: the address it dispatches to and the artifact
      // the runner stages read the same layers.
      config,
      workflow: 'deploy.yml',
    });

    await dispatchAndFollow({
      type: 'backend',
      does: 'CI deploys this backend.',
      workflow,
      owner,
      repo,
      dir: self.firebaseProjectPath,
      snapshot: self.argv?.snapshot,
      dryRun,
      logger: { log: (line) => this.log(chalk.gray(`  ${line}`)), warn: (line) => this.logWarning(`  ${line}`) },
      env: this.env,
    });
  }

  /**
   * The direct lane (`--direct`): the deploy itself, from this machine or from
   * the runner the workflow started.
   *
   * @param {object} config - The lane's production config, read once in `execute()`.
   * @returns {Promise<number|undefined>} 1 when the deploy was refused, its reason printed.
   */
  async deployDirect(config) {
    const self = this.main;
    const only = self.argv?.only ? ` --only ${self.argv.only}` : '';

    // The plan and nothing else, the same line the other three print.
    if (self.argv?.dryRun) {
      return this.log(dryRunLine(`run firebase deploy${only} on this computer`));
    }

    if (refuseWhenToolsMissing(self.firebaseProjectPath, 'deploy', ['firebase'], { env: this.env })) return 1;

    const logPath = this.getLogsPath('deploy.log');
    const detachLog = attachLogFile(logPath, { env: this.env });
    const deployingFunctions = !self.argv?.only || String(self.argv.only).split(',').some((t) => t.trim().startsWith('functions'));
    let staging = null;

    // One stop for every step, asked for ahead of each: a step of this process's own ends by itself,
    // and one that blocked it, the stage say, left a stop waiting to be heard
    const stop = hearStop();

    // Opened at the attach, so a refusal anywhere below still takes this layer off.
    try {
      this.log(chalk.gray(`  Logs saving to: ${logPath}\n`));

      // Before anything is built or sent: what Google would refuse at the end of the
      // upload, the account the functions run as, which the staged key names, and the
      // rule without which the Firebase CLI fails a deploy that is live already.
      if (deployingFunctions) {
        if (await refuseV1Functions({ projectDir: self.firebaseProjectPath, projectId: this.getProjectId(), only: self.argv?.only, env: this.env, stop })) return 1;
        await stop.throwIfAsked();

        if (!deployAccount(self.firebaseProjectPath)) {
          throw refusal(`No ${SERVICE_ACCOUNT_FILE}, and the functions run as the account it names. Run npx omega manage --service=cloud at the brand root.`);
        }

        if (await refuseNoImageRule({ projectDir: self.firebaseProjectPath, projectId: this.getProjectId() })) return 1;
        await stop.throwIfAsked();
      }

      // Once per deploy, BEFORE the stage: the verdict rides dist/.env as
      // OMEGA_LICENSE_STATUS (keyless gates the payment provider libraries at
      // runtime). A key that cannot be answered for throws, which stops the
      // deploy rather than shipping the wrong verdict.
      const licenseStatus = (await resolveLicenseStamp({
        // The verdict rides the artifact (dist/.env), so it is asked for against
        // the PRODUCTION config, the same environment the stage below composes
        // both halves of the upload for.
        config,
        production: true,
        env: this.env,
      })).status;
      this.log(chalk.gray(`  License: ${licenseStatus}\n`));
      await stop.throwIfAsked();

      // dist/ is staged output (src/dist pillar): a fresh stage carries the
      // composed config + public/ hosting boilerplate across the upload boundary.
      // The upload is composed for PRODUCTION: base .env + `.env.production`,
      // and no other environment's overlay ever rides along.
      await this.ensureStaged({ environment: 'production', licenseStatus });
      await stop.throwIfAsked();

      // --only above passes through (e.g. `omega deploy --only hosting` deploys
      // hosting on Spark plans where functions would demand Blaze).

      // Google's build installs what the upload holds and nothing around it, so the pack step puts the
      // brand's locked versions and its local packages into the staged tree, never into another codebase
      const functionsPath = path.join(self.firebaseProjectPath, STAGED_DIR);

      staging = deployingFunctions
        ? await stageLocalPackages({ dir: functionsPath, log: (message) => this.log(message), stop, env: this.env })
        : null;

      // The publish step: a stop lets it go on to its end, then the cleanup below runs and nothing further starts
      await stop.throwIfAsked();
      const command = `firebase deploy${only}`;
      const end = await sendUntilEvents(() => this.sendDeploy(command, stop), { stop, log: (line) => this.logWarning(`  ${line}`) });

      if (end.code === 0) {
        require('@omega.js/devkit/deploy-record').recordDeploy({ dir: self.firebaseProjectPath, target: targetNameFromDir(self.firebaseProjectPath) || 'backend', detail: { method: 'firebase' } });
      }
      assertEnded(command, end);
    } finally {
      if (staging) {
        await staging.restore();
      }
      detachLog();
      stop.unhear();
    }
  }

  /**
   * Run `firebase deploy` once, its output shown and kept.
   *
   * @param {string} command - The whole command line.
   * @param {object} stop - The deploy's hearStop.
   * @returns {Promise<{ end: object, output: string }>} How it ended, as startProgram's `closed`
   *   answers it, and what it printed on both streams.
   */
  async sendDeploy(command, stop) {
    const { child, closed } = spawnShell(command, {
      cwd: this.main.firebaseProjectPath,
      stdio: ['inherit', 'pipe', 'pipe'],
      env: { ...this.env, FORCE_COLOR: '1', ...FIREBASE_DISCOVERY },
      finishes: true,
      stop,
    });

    // Each stream is kept on its own, or a line of one could split a line of the other
    const printed = { stdout: '', stderr: '' };
    for (const name of ['stdout', 'stderr']) {
      child[name].setEncoding('utf8');
      child[name].on('data', (data) => {
        printed[name] += data;
        process[name].write(data);
      });
    }

    const end = await closed;
    return { end, output: `${printed.stdout}\n${printed.stderr}` };
  }

  getProjectId() {
    try {
      return loadJSON(path.join(this.main.firebaseProjectPath, '.firebaserc')).projects?.default;
    } catch {
      return null;
    }
  }
}

module.exports = DeployCommand;
