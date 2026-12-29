const BaseCommand = require('./base-command');
const path = require('path');
const chalk = require('chalk').default;
const WatchCommand = require('./watch');
const { exitOnStop } = require('@omega.js/devkit/stop-signals');
const { spawnShell } = require('../utils/spawn-shell');
const { createChildLog } = require('../utils/attach-log-file');
const { FIREBASE_NPM, FIREBASE_DISCOVERY } = require('../utils/stack-env.js');
const { refuseWhenCustom } = require('../utils/project-type');
const { resolveProjectId } = require('../utils/project-id');
const { hostingPortReader } = require('./emulator-lost-port');
const { isDemoProject, NO_HOSTING_PORT, noHostingPortError, takenPortError } = require('@omega.js/config');

class ServeCommand extends BaseCommand {
  async execute() {
    const self = this.main;
    const projectDir = self.firebaseProjectPath;

    // Custom-server mode boots its own server, not the emulator suite
    if (refuseWhenCustom(projectDir, 'serve', { env: this.env })) return 1;

    // logs/dev.log holds our own output PLUS every chunk of the firebase child,
    // mirrored to our stdout. The dist/dev.log wired further down is the
    // child-only view, and the one that rolls on each reload.
    this.attachVerbLog('dev');
    const { lostPortError, searchStart, movedPortsLine, resolvePorts, writePortsFile, clearPortsFile } = require('@omega.js/config');
    const { loadEmulatorPorts } = require('./setup-tests/emulator-config.js');

    // HTTPS: proxy on the public port (classic 5002), firebase serve on an
    // internal port (classic 5443). Disable with --no-https.
    const httpsEnabled = self.argv.https !== false;

    // Allocate instead of killing the incumbent: a taken port bumps +1
    // (a second brand's serve just lands next door). An explicit --port (or
    // positional) PINS: busy = hard error, never a silent move.
    const flagPort = parseInt(self.argv.port || self.argv?._?.[1], 10) || null;
    if (flagPort === NO_HOSTING_PORT && !httpsEnabled) throw noHostingPortError('--port');
    const pick = async (wanted, firebaseGets) => {
      const { ports, bumped } = await resolvePorts({
        wanted,
        // Firebase puts the functions on the port after the one it is given
        pairs: [firebaseGets],
        // Firebase gets the public port when no certificate can be had. A pinned one is refused here by its flag
        hosting: flagPort ? [] : ['public'],
        // No env: a flag stays where it is typed in a test run too, and the rest of `wanted` is test ports already
        env: {},
      });
      // The flag is no config pin, so a move off it is refused here, in the flag's own name
      if (flagPort && ports.public !== flagPort) throw takenPortError(flagPort, '--port', { pair: firebaseGets === 'public' });
      if (bumped.length) this.log(chalk.yellow(`  ${movedPortsLine(bumped, ports)}\n`));
      return ports;
    };
    const wantedPublic = flagPort || searchStart(loadEmulatorPorts(projectDir).hosting, { env: this.env });
    const picked = httpsEnabled
      ? await pick({ public: wantedPublic, internal: searchStart(5443, { env: this.env }) }, 'internal')
      : await pick({ public: wantedPublic }, 'public');
    const internalPort = picked.internal;
    let port = picked.public;

    // Wipe stale firebase-tools debug logs + any leftover @omega.js/backend logs from older
    // versions. Keeps the project tree clean across runs.
    this.sweepStaleLogs();

    // firebase serve watches the staged tree, so a re-stage on a src edit IS the
    // hot reload. `development` is pinned, as in the emulator: the composed
    // dist/.env never follows the shell's environment.
    await this.ensureStaged({ environment: 'development' });
    const stageWatch = this.startStageWatch({ environment: 'development' });

    // Everything this command started, taken down once its server has ended, by itself or by a stop, or lost its port
    const closers = [() => stageWatch.close()];
    const programs = [];
    let served = Promise.resolve();
    let cleaned = null;
    const cleanUp = () => (cleaned ??= (async () => {
      closers.forEach((close) => close());
      await Promise.all(programs.map((program) => this.endProgram(program)));
    })());
    const stop = exitOnStop(async () => {
      await served.catch(() => {});
      await cleanUp();
    });

    // Start @omega.js/backend watcher in background
    programs.push(new WatchCommand(self).startBackground({ stop }));

    // Start HTTPS proxy if enabled. If certs can't be obtained, fall back to
    // plain HTTP: don't set OMEGA_HTTPS_PORT or redirect to the internal port.
    let proxy = null;
    try {
      if (httpsEnabled) {
        proxy = await this._startHttpsProxy(port, internalPort, projectDir);
        // Firebase gets the public port after all, and with it the next one
        if (proxy === null) port = (await pick({ public: port }, 'public')).public;
      }
    } catch (error) {
      await cleanUp();
      throw error;
    }
    const httpsReady = proxy !== null;
    if (httpsReady) closers.push(() => proxy.close());

    // Start Stripe webhook forwarding in background, aimed at the port that
    // actually speaks plain http: the internal firebase-serve port under the
    // https proxy, the public port otherwise. Hosting's port from firebase.json
    // would point http at the TLS proxy, a dead target.
    programs.push(this.startStripeWebhookForwarding(httpsReady ? internalPort : port, { stop }));

    // Publish the resolved map for siblings: `omega dev` composes it
    // into the page chrome, so @omega.js/client's getApiUrl follows even a
    // bumped serve. `https` = the mkcert proxy, `hosting` = wherever hosting
    // speaks plain http. Retracted when the firebase child exits.
    writePortsFile(projectDir, httpsReady
      ? { https: port, hosting: internalPort }
      : { hosting: port }, {}, { env: this.env });
    closers.push(() => clearPortsFile(projectDir, { env: this.env }));

    // The firebase child's own log, apart from firebase-tools' *-debug.log files.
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

    // A demo-* project has no live project, and `firebase serve`'s hosting
    // fetches LIVE site config, so hosting answers 403. Functions still serve:
    // warn, go on, and point at the hosting EMULATOR.
    const serveProjectId = resolveProjectId(projectDir, { env: this.env });
    if (isDemoProject(serveProjectId)) {
      this.log(chalk.yellow(`  ⚠ ${serveProjectId} is a demo-* (emulator-only) project — the hosting upstream will 403 here.`));
      this.log(chalk.yellow(`    Use ${chalk.cyan('omega emulator')} for demo-* hosting (its hosting emulator serves it fine).\n`));
    }

    // Execute with tee to log file
    const firebasePort = httpsReady ? internalPort : port;
    const firebaseEnv = {
      ...this.env,
      FORCE_COLOR: '1',
      ...FIREBASE_NPM,
      ...FIREBASE_DISCOVERY,
    };

    if (httpsReady) {
      // The child's calls to its own API loop through the HTTPS proxy, so it
      // TRUSTS the local mkcert root rather than switching verification off. A
      // shell-set value wins; only a host whose mkcert root is gone takes the
      // bypass below.
      const { mkcertCaRootPem } = require('@omega.js/devkit/local-https');
      const caPem = this.env.NODE_EXTRA_CA_CERTS || mkcertCaRootPem({ env: this.env });

      if (caPem) {
        firebaseEnv.NODE_EXTRA_CA_CERTS = caPem;
      } else {
        firebaseEnv.NODE_TLS_REJECT_UNAUTHORIZED = '0';
        this.log(chalk.yellow('  mkcert root CA not found — internal calls fall back to NODE_TLS_REJECT_UNAUTHORIZED=0 (Node will warn)'));
      }
      firebaseEnv.OMEGA_HTTPS_PORT = String(port);
    }
    // Where hosting speaks plain http (the env channel: functions inherit)
    firebaseEnv.OMEGA_HOSTING_PORT = String(firebasePort);

    const server = spawnShell(`firebase serve --port ${firebasePort}`, {
      cwd: projectDir,
      stdio: ['inherit', 'pipe', 'pipe'],
      env: firebaseEnv,
      stop,
    });
    programs.push(server);
    const { child, closed } = server;

    // Hosting on any other port ends the command: the ports file, the proxy and the functions all have this one
    const readHostingPort = hostingPortReader(firebasePort);
    const hostingLost = new Promise((resolve, reject) => {
      child.stdout.on('data', (data) => {
        if (readHostingPort(data.toString())) reject(lostPortError(firebasePort, 'hosting'));
      });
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
    const { code, stopped } = await Promise.race([closed, hostingLost]).finally(cleanUp);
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
      env: this.env,
    });

    if (!certs) {
      this.log(chalk.yellow('  HTTPS disabled — could not obtain certificates.'));
      this.log(chalk.yellow(`  Install mkcert for trusted local HTTPS: ${mkcertInstallHint()}\n`));
      if (httpsPort === NO_HOSTING_PORT) throw noHostingPortError('--port');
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
