const BaseCommand = require('./base-command');
const path = require('path');
const chalk = require('chalk').default;
const WatchCommand = require('./watch');
const { exitOnStop } = require('@omega.js/devkit/stop-signals');
const { spawnShell } = require('../utils/spawn-shell');
const { createChildLog } = require('../utils/attach-log-file');
const { refuseWhenCustom } = require('../utils/project-type');
const { isDemoProject } = require('@omega.js/config');

class ServeCommand extends BaseCommand {
  async execute() {
    const self = this.main;
    const projectDir = self.firebaseProjectPath;

    // Custom-server mode boots its own server, not the emulator suite (#584)
    if (refuseWhenCustom(projectDir, 'serve')) return 1;

    // The backend's dev loop → <targetRoot>/logs/dev.log (#197). A SUPERSET of the
    // firebase CHILD's dist/dev.log wired further down: our own output (port
    // allocation, proxy, watcher) PLUS every child chunk, because we mirror the
    // child to our stdout and this tee catches it there. dist/dev.log is the
    // child-only view — and the one that rolls on each reload.
    this.attachVerbLog('dev');
    const { isPortFree, resolvePorts, writePortsFile, clearPortsFile } = require('@omega.js/config');
    const { loadEmulatorPorts } = require('./setup-tests/emulator-config.js');

    // HTTPS: proxy on the public port (classic 5002), firebase serve on an
    // internal port (classic 5443). Disable with --no-https.
    const httpsEnabled = self.argv.https !== false;

    // N7: allocate instead of killing the incumbent — a taken port bumps +1
    // (a second brand's serve just lands next door). An explicit --port (or
    // positional) PINS: busy = hard error, never a silent move.
    const flagPort = parseInt(self.argv.port || self.argv?._?.[1], 10) || null;
    const pins = {};
    if (flagPort) {
      if (!(await isPortFree(flagPort))) {
        throw new Error(`Port ${flagPort} (pinned via --port) is already in use — free it or pick another`);
      }
      pins.public = flagPort;
    }
    const { ports: servePorts, bumped } = await resolvePorts({
      wanted: {
        public: flagPort || loadEmulatorPorts(projectDir).hosting || 5000,
        internal: 5443,
      },
      pins,
    });
    const port = servePorts.public;
    const internalPort = servePorts.internal;
    if (bumped.length) {
      this.log(chalk.yellow(`  Ports bumped (classic taken): ${bumped.map((name) => `${name}→${servePorts[name]}`).join(', ')}\n`));
    }

    // Wipe stale firebase-tools debug logs + any leftover @omega.js/backend logs from older
    // versions. Keeps the project tree clean across runs.
    this.sweepStaleLogs();

    // functions/ is staged output (src/dist pillar): stage fresh + re-stage on
    // src edits — firebase serve watches the functions dir, so a re-stage IS
    // the hot reload. Closed when the firebase child exits below.
    // `development` is PINNED (#586), the same local lane as the emulator: the
    // composed dist/.env follows the LANE, never the shell's environment.
    await this.ensureStaged({ environment: 'development' });
    const stageWatch = this.startStageWatch({ environment: 'development' });

    // What the server needs beside it, taken down once it has ended, by itself or by a stop
    const closers = [() => stageWatch.close(), () => clearPortsFile(projectDir)];
    const beside = [];
    let served = Promise.resolve();
    let cleaned = null;
    const cleanUp = () => (cleaned ??= (async () => {
      closers.forEach((close) => close());
      await Promise.all(beside.map((program) => this.endProgram(program)));
    })());
    const stop = exitOnStop(async () => {
      await served.catch(() => {});
      await cleanUp();
    });

    // Start @omega.js/backend watcher in background
    beside.push(new WatchCommand(self).startBackground({ stop }));

    // Start HTTPS proxy if enabled. If certs can't be obtained, fall back to
    // plain HTTP: don't set OMEGA_HTTPS_PORT or redirect to the internal port.
    const proxy = httpsEnabled
      ? await this._startHttpsProxy(port, internalPort, projectDir)
      : null;
    const httpsReady = proxy !== null;
    if (httpsReady) closers.push(() => proxy.close());

    // Start Stripe webhook forwarding in background, aimed at the port that
    // actually speaks plain http: the internal firebase-serve port under the
    // https proxy, the public port otherwise. (Pre-N7 it re-derived hosting
    // from firebase.json and pointed http at the TLS proxy — a dead target.)
    beside.push(this.startStripeWebhookForwarding(httpsReady ? internalPort : port, { stop }));

    // Publish the resolved map for siblings (N7): `omega dev` composes it
    // into the page chrome, so @omega.js/client's getApiUrl follows even a
    // bumped serve. `https` = the mkcert proxy, `hosting` = wherever hosting
    // speaks plain http. Retracted when the firebase child exits.
    writePortsFile(projectDir, httpsReady
      ? { https: port, hosting: internalPort }
      : { hosting: port });

    // The firebase child's own log, beside firebase-tools' *-debug.log files.
    // The reset sentinel lets a sibling process ask this long-lived log for a
    // fresh slate mid-run; the poll + roll live in the shared child-log sink.
    const logPath = this.getLogsPath('dev.log');
    const RELOAD_MARKER = /Using node@\d+ from host\./;
    const childLog = createChildLog({
      logPath,
      resetPath: this.getTempPath('dev.log.reset'),
    });
    closers.push(() => childLog.close());
    let reloadCount = 0;

    this.log(chalk.gray(`  Logs saving to: ${logPath}\n`));

    // demo-* projects are emulator-only by convention: `firebase serve`'s
    // hosting upstream fetches LIVE site config and 403s (there is no live
    // project to reach; the serve mechanics themselves are fine).
    // Functions still serve, so warn-and-continue and point
    // at the hosting EMULATOR for the full surface.
    const { resolveProjectId } = require('./firebase-init');
    const serveProjectId = resolveProjectId(projectDir);
    if (isDemoProject(serveProjectId)) {
      this.log(chalk.yellow(`  ⚠ ${serveProjectId} is a demo-* (emulator-only) project — the hosting upstream will 403 here.`));
      this.log(chalk.yellow(`    Use ${chalk.cyan('omega emulator')} for demo-* hosting (its hosting emulator serves it fine).\n`));
    }

    // Execute with tee to log file
    const firebasePort = httpsReady ? internalPort : port;
    const firebaseEnv = {
      ...process.env,
      FORCE_COLOR: '1',
    };

    if (httpsReady) {
      // Internal calls (getApiUrl → BEMClient) loop through the HTTPS proxy
      // under the local mkcert certificate: the child TRUSTS that root (#795)
      // instead of switching verification off, so Node prints no warning. A
      // shell-set value wins verbatim; a host whose mkcert root vanished under
      // existing certs still takes the old bypass.
      const { mkcertCaRootPem } = require('@omega.js/devkit/local-https');
      const caPem = process.env.NODE_EXTRA_CA_CERTS || mkcertCaRootPem();

      if (caPem) {
        firebaseEnv.NODE_EXTRA_CA_CERTS = caPem;
      } else {
        firebaseEnv.NODE_TLS_REJECT_UNAUTHORIZED = '0';
        this.log(chalk.yellow('  mkcert root CA not found — internal calls fall back to NODE_TLS_REJECT_UNAUTHORIZED=0 (Node will warn)'));
      }
      firebaseEnv.OMEGA_HTTPS_PORT = String(port);
    }
    // Where hosting speaks plain http (N7 env channel — functions inherit)
    firebaseEnv.OMEGA_HOSTING_PORT = String(firebasePort);

    const { child, closed } = spawnShell(`firebase serve --port ${firebasePort}`, {
      cwd: projectDir,
      stdio: ['inherit', 'pipe', 'pipe'],
      env: firebaseEnv,
      stop,
    });
    child.stdout.on('data', (data) => {
      process.stdout.write(data);
      const text = data.toString();
      if (RELOAD_MARKER.test(text)) {
        reloadCount++;
        if (reloadCount > 1) {
          childLog.roll();
        }
      }
      childLog.write(data);
    });

    child.stderr.on('data', (data) => {
      process.stderr.write(data);
      childLog.write(data);
    });

    served = closed;
    const { code, stopped } = await closed.finally(cleanUp);
    if (code !== 0) this.log(chalk.gray('\n  Server stopped.\n'));
    // A page still open on the proxy would hold this process up; after a stop, exitOnStop ends it
    if (stopped === null) process.exit(code);
    return code;
  }

  // The mechanism lives in @omega.js/devkit/local-https (shared with
  // `omega emulator` and web's `omega dev`): mkcert certs in .temp/certs
  // (staleness-checked), TLS proxy on the public port → plain-http target.
  async _startHttpsProxy(httpsPort, httpPort, projectDir) {
    const { ensureLocalHttpsCerts, startLocalHttpsProxy, mkcertInstallHint } = require('@omega.js/devkit/local-https');

    const certs = await ensureLocalHttpsCerts({
      certsDir: path.join(this.getTempPath(), 'certs'),
      log: (line) => this.log(chalk.gray(`  ${line}`)),
    });

    if (!certs) {
      this.log(chalk.yellow('  HTTPS disabled — could not obtain certificates.'));
      this.log(chalk.yellow(`  Install mkcert for trusted local HTTPS: ${mkcertInstallHint()}\n`));
      return null;
    }

    return startLocalHttpsProxy({
      port: httpsPort,
      targetPort: httpPort,
      certs,
      log: (line) => this.log(chalk.green(`  ${line}`)),
    });
  }
}

module.exports = ServeCommand;
