/**
 * `omega dev`: dev-mode assets, then Eleventy watch + serve over src/, then
 * asset watchers that rebuild bundles IN PLACE. Dev URLs are stable, so the
 * rendered HTML stays valid without a re-render.
 *
 * Port: 4000 plus this target's position among the web targets; a taken port
 * bumps. `--port` or config `ports.website` PINS it: busy is a hard error.
 * The run holds it to its end; lost to another program all the same, the run ends.
 * A sibling backend's live ports are read PER RESPONSE, never at boot: a backend
 * that boots after this server, or restarts onto bumped ports, is the normal
 * case. `--local` links the monorepo first (docs/shared/local-dev.md).
 */
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const jetpack = require('fs-jetpack');
const Logger = require('@omega.js/devkit/logger');
const { refreshLiveManifest } = require('../live-manifest.js');
const {
  CLASSIC_PORTS, isTcpPortFree, lostPortError, takenPortError, resolvePorts, envPort,
  readSiblingPorts, writePortsFile, clearPortsFile,
  hasOmegaConfig, loadConfig, targetPortOffset,
} = require('@omega.js/config');
const { setEnvironment } = require('@omega.js/config/environment');
const { isPlainObject } = require('@omega.js/config/merge');
const { emitIcons } = require('@omega.js/devkit/icons');
const { watchEnvChain } = require('@omega.js/devkit/env-watch');
const { ensureLocalHttpsCerts, startLocalHttpsProxy, mkcertInstallHint } = require('@omega.js/devkit/local-https');
const { exitOnStop } = require('@omega.js/devkit/stop-signals');
const { isInside } = require('@omega.js/devkit/typed-path');
const attachLogFile = require('@omega.js/devkit/attach-log-file');
const { ensureTarget } = require('./lib/ensure-target.js');
const { watchInBatches } = require('./lib/watch-batches.js');
const { emitLanguageFlags } = require('../language-flags.js');
const { buildAssets } = require('../assets.js');
const { buildServiceWorker, writeBuildMeta } = require('../service-worker.js');
const { resolveStaticDirs, copyStaticAssets, hasFaviconSet, brandmarkSvgUrl } = require('../static-assets.js');
const { devImageFallback } = require('../imagemin.js');
const { configureOmega } = require('../engine.js');
const reads = require('@omega.js/devkit/reads');
const { reconcileSampleContent } = require('../sample-content.js');
const { assetLayers, frameworkDirs, layerRoots } = require('../layers.js');
const { SECTION_DIRS } = require('../sections.js');
const { consumerPaths, loadSiteData, brandLevels } = require('../consumer.js');
const { resolveClientEntry } = require('../paths.js');
const { writeJson } = require('@omega.js/devkit/write-json');

const logger = new Logger('dev');

const WATCH_DEBOUNCE_MS = 250;
// The rescan lane settles faster than the asset lane: a scan is a readdir, and
// the sooner it lands the sooner a permalink collision is on screen.
const RESCAN_DEBOUNCE_MS = 50;
// How often a re-arming watcher probes for its directory to come back. A
// prepare's wipe-to-rewrite gap is a build's worth of time, so a coarse probe
// costs nothing and never busy-loops.
const REARM_POLL_MS = 200;

module.exports = async function (options) {
  options = options || {};
  // ONE object down the whole run, never a copy: the `.env` watcher reloads the one that was loaded
  const { env = process.env } = options;

  // The verb names the environment for its whole run: a dev loop is
  // development, so the config overlay, the build meta and the emulator gates
  // all answer the same word without asking the machine.
  setEnvironment('development', { env });

  // Tee the whole run to <targetRoot>/logs/dev.log, before anything else runs,
  // so a crash on the way up is already in the file.
  attachLogFile(path.join(consumerPaths().root, 'logs', 'dev.log'), { env });

  // The local scaffold: idempotent, offline, and quiet on a converged target.
  ensureTarget({ projectDir: consumerPaths().root, env, log: (line) => logger.log(line), warn: (line) => logger.warn(line) });

  // Every way this dev server is asked to stop, from here on: what it started ends, then it exits
  // deliberately, so the `exit` hook below retracts the ports file.
  const stop = exitOnStop();
  if (options.local) {
    await linkBrandToMonorepo(stop, { env });
  }

  const paths = consumerPaths();
  const siteData = loadSiteData(paths.root, { env });
  // The target's own package.json: read ONCE and handed to both consumers: the
  // build manifest and the page chrome's OMEGA_BUILD_JSON bake (the client's
  // release tag).
  const projectPackage = jetpack.read(path.join(paths.root, 'package.json'), 'json');
  const version = projectPackage?.version;
  const clientEntry = resolveClientEntry();
  const { port, wanted, bumped } = await resolveWebsitePort(paths.root, Number(options.port) || null, { env });

  // HTTPS (same contract as the backend's serve/emulator): the PUBLIC website
  // port speaks TLS through the shared mkcert proxy; eleventy sits on an
  // internal plain-http port behind it (WebSocket live-reload tunnels through).
  // `--no-https` or no mkcert → plain http on the public port, as before.
  let httpsCerts = null;
  if (options.https !== false) {
    httpsCerts = await ensureLocalHttpsCerts({
      certsDir: path.join(paths.root, '.temp', 'certs'),
      log: (line) => logger.log(line),
      env,
    });

    if (!httpsCerts) {
      logger.log(`HTTPS disabled — could not obtain certificates (install mkcert: ${mkcertInstallHint()})`);
    }
  }

  // The resolved website ORIGIN — protocol and port together, since only this
  // point in the boot knows whether the public port speaks TLS. Everything that
  // needs "where the dev website answers" reads THIS: site.url, the page chrome,
  // and the ports file siblings read.
  const origin = devWebsiteOrigin(port, httpsCerts !== null);
  applyDevSiteUrl(siteData, origin);

  // LIVE, never a snapshot: both the baked page chrome and the auth-emulator
  // proxy resolve the sibling backend's map at use time.
  const devPorts = devPortsOption(paths.root, port, origin);
  const authPort = () => devPorts().ports.auth;

  // The layer options every asset lane below reads (layers.js), from the Eleventy
  // input dir as every other caller's are, so a target's own src/themes/<id> is seen,
  // and the brand's and its company's beside it.
  const { brandRoot, companyRoot } = brandLevels(paths.root, { env });
  const layering = { consumerDir: paths.src, brandRoot, companyRoot, siteData };
  const assetRoots = assetLayers(layering);
  const framework = frameworkDirs(layering);

  // ---- Sample content on disk (docs/web/omega-sections-spec.md): mirror the
  // injected filler under the gitignored .omega/sample-content/ so it can be
  // read and copied: machine-owned, regenerated every boot, gone per-collection once the
  // consumer owns that collection.
  const samples = reconcileSampleContent({
    targetRoot: paths.root,
    consumerDir: paths.src,
    defaultsDir: framework.defaultsDir,
    env,
  });
  if (samples.written.length) {
    logger.log(`Sample content: ${samples.written.length} files → ${path.relative(paths.root, samples.root)}/ (gitignored, regenerated each boot)`);
  }
  samples.removed.forEach((collectionDir) => logger.log(`Sample content: ${collectionDir} is yours now — materialized samples removed`));

  // ---- Fresh output + dev assets
  fs.rmSync(paths.out, { recursive: true, force: true });

  const build = (only) => buildAssets({
    ...assetRoots,
    themesDir: framework.themesDir,
    coreDir: framework.coreDir,
    outDir: paths.out,
    clientEntry,
    dev: true,
    only,
    env,
  });

  // Static assets (the derived brand image + src/assets) resolve up front:
  // the manifest's favicon flag depends on what will ship
  const staticDirs = await resolveStaticDirs({ brandRoot, companyRoot, assetsDir: paths.assets, name: siteData.brand.name, log: (line) => logger.log(line) });

  const manifest = await build();
  manifest.favicons = hasFaviconSet(staticDirs);
  manifest.brandmarkSvg = brandmarkSvgUrl(staticDirs);
  writeJson(paths.manifest, manifest);
  logger.log('Assets built (dev mode: stable names, no minify, sourcemaps)');

  // ---- Service worker + build meta (/service-worker.js, /build.json;
  // /build.js is the engine's): dev serves the REAL service worker so push/caching are
  // testable; registration takeover + cache eviction keep one localhost
  // port safe across different projects.
  const buildSw = async () => {
    writeBuildMeta({
      siteData,
      outDir: paths.out,
      env,
      version,
      consumerDir: paths.src,
      clientEntry,
      manifest,
    });
    await buildServiceWorker({
      consumerDir: paths.src,
      outDir: paths.out,
      clientEntry,
      dev: true,
      env,
    });
  };
  await buildSw();

  // Copied once at boot; they change rarely, so no watcher (restart to pick
  // up new ones)
  copyStaticAssets({ staticDirs, outDir: paths.out });

  // Runtime icon set (/assets/icons/) — the browser-side auto-renderer fetches
  // these on demand (JS-set fa-* markup, e.g. the share buttons); emitted once
  // at boot like the statics (the set never changes mid-dev).
  emitIcons({ outDir: paths.out, coreIconsDir: path.join(framework.coreDir, 'icons'), env });
  emitLanguageFlags({ outDir: paths.out });

  // ---- Rebuild assets in place on source changes
  // A rebuild folds its content lists (the font preloads, `js.imports`) into
  // the LIVE manifest, so the served head never waits on an unrelated edit.
  // The manifest file is the courier (the watch target registered below).
  watchAssetSources({
    dirs: assetWatchDirs(layering),
    clientDist: path.dirname(clientEntry),
    build,
    manifest,
    manifestPath: paths.manifest,
  });

  // The .env chain is a dev INPUT too: an edit to any layer reloads the cascade
  // into `env`, so a new, edited or dropped key lands on the next rebuild.
  // A SHELL-set value still wins over every file.
  watchEnvSources(paths.root, { env });

  // The consumer's service-worker entry lives OUTSIDE the asset trees
  // (src/service-worker.js) — its own watcher; the browser picks the new
  // worker up on the next reload's registration update check.
  const consumerSwEntry = path.join(paths.src, 'service-worker.js');
  if (fs.existsSync(consumerSwEntry)) {
    let swTimer = null;
    fs.watch(consumerSwEntry, () => {
      clearTimeout(swTimer);
      swTimer = setTimeout(() => {
        buildSw()
          .then(() => logger.log('Service worker rebuilt — reload to activate the new worker'))
          .catch((error) => logger.error('Service worker rebuild failed:', error));
      }, WATCH_DEBOUNCE_MS);
    });
  }

  // ---- Eleventy watch + serve
  const Eleventy = require('@11ty/eleventy').default;
  let rescanWatchers = [];
  const elev = new Eleventy(paths.src, paths.out, {
    quietMode: true,
    configPath: false,
    config: (eleventyConfig) => {
      eleventyConfig.setServerOptions(devServerOptions(paths.out, authPort, devPorts));
      // The asset manifest is a template INPUT (its URLs, font preloads and
      // `js.imports`), rewritten when a rebuild moves either list. Watching the
      // file re-renders with no config reset: the engine holds the object.
      eleventyConfig.addWatchTarget(paths.manifest);
      // Arms the watch registration the config build below fills in: the reset
      // union goes to Eleventy, the rescan union to the light content watcher. A
      // config reset re-runs this callback, so the old watchers close first.
      registerTemplateWatchTargets(eleventyConfig, {
        onRescans: (rescans) => {
          rescanWatchers.forEach((watcher) => watcher.close());
          rescanWatchers = watchRescanTargets(rescans);
        },
      });
      return configureOmega(eleventyConfig, {
        ...layering,
        assetManifest: manifest,
        env,
        environment: 'development',
        version,
        packageName: projectPackage?.name,
        dev: devPorts,
      });
    },
  });

  await elev.init();
  await watchInBatches(elev);
  try {
    await startServers(elev, port, httpsCerts);
  } catch (error) {
    // The watchers above would hold this process up past its error
    logger.error(error.lostPort ? error.message : error);
    process.exit(1);
  }

  // Publish the PUBLIC website port for sibling tools (the internal eleventy port
  // is plumbing) and retract it on shutdown. The ORIGIN rides along, because a
  // sibling reading `website: 4000` cannot know whether this run speaks TLS.
  writePortsFile(paths.root, { website: port }, { origin });
  process.on('exit', () => clearPortsFile(paths.root));

  if (bumped) {
    logger.log(`Port ${wanted} was taken, bumped to ${port}`);
  }
  logger.log(`Dev server: ${httpsCerts ? 'https' : 'http'}://localhost:${port}`);
};

/**
 * Start Eleventy's dev server, and with certificates the TLS terminator in front of it. Answers once they listen.
 * @param {object} elev - The Eleventy instance, its watch listening
 * @param {number} port - The public website port
 * @param {{ key: string, cert: string }|null} httpsCerts - The mkcert pair, null for plain http
 * @returns {Promise<void>} Rejects with lostPortError when another program took the public port since it was resolved
 */
async function startServers(elev, port, httpsCerts) {
  if (httpsCerts) {
    // Picked now, not with the public port: nobody is told this one, so it needs no holding through the build
    const { ports } = await resolvePorts({ wanted: { internal: 4443 }, claimed: new Set([port]) });
    const targetPort = await listenOn(elev, ports.internal);
    await startLocalHttpsProxy({ port, targetPort, certs: httpsCerts, log: (line) => logger.log(line) });
    return;
  }

  // The check covers what the port it took cannot show: on macOS a program on 127.0.0.1 alone and
  // Eleventy's server share one with no error. TCP alone: the UDP socket on it is this run's own hold
  if (!(await isTcpPortFree(port)) || (await listenOn(elev, port)) !== port) throw lostPortError(port, 'website');
}

/**
 * Start Eleventy's dev server and wait until it listens. It tries the next ports by itself when the one it was
 * given is held, with no word of it.
 * @param {object} elev - The Eleventy instance
 * @param {number} port - The port to start from
 * @returns {Promise<number>} The port it took
 */
async function listenOn(elev, port) {
  await elev.serve(port);
  const devServer = elev.eleventyServe.server;
  await devServer.ready();
  return devServer.server.address().port;
}

/**
 * The dirs the asset watcher rebuilds on: the `assets` lane's brand and theme
 * levels, core's js and css, and the brand's own section folders (a theme's sit
 * inside its root above). Existing dirs only: fs.watch needs one.
 * @param {object} options - layers.js's layer options ({ consumerDir, siteData, ... })
 * @returns {string[]} the dirs to watch
 */
function assetWatchDirs(options) {
  const { coreDir } = frameworkDirs(options);
  const brandSectionBases = layerRoots('sections', options).filter((root) => root.layer === 'consumer');
  return [
    ...layerRoots('assets', options).filter((root) => root.layer !== 'framework').map((root) => root.dir),
    path.join(coreDir, 'js'),
    path.join(coreDir, 'css'),
    ...brandSectionBases.flatMap((root) => SECTION_DIRS.map((dir) => path.join(root.dir, dir))),
  ].filter((dir) => fs.existsSync(dir));
}

// The session's server-options objects, keyed by (outDir, authPort) — why they
// must be the IDENTICAL object on every config reset is in devServerOptions.
const SERVER_OPTIONS = new Map();

/**
 * Dev-server options. The auth-emulator proxy goes FIRST: it owns whole URL
 * prefixes, so it must run before the clean-URL rewriter reads one as a page.
 *
 * ONE object per key for the life of the process: Eleventy restarts the server
 * on a config reset when the options compare unequal, and rebuilt middleware
 * functions always do. A burst of restarts dies on ERR_SERVER_ALREADY_LISTEN.
 * @param {string} outDir
 * @param {number|function} [authPort] - the auth emulator port, or a GETTER read per request (keyed as `live`)
 * @param {function} [devChrome] - the live dev-chrome getter; given, `/build.js` is rewritten to carry it
 * @returns {object} setServerOptions() payload
 */
function devServerOptions(outDir, authPort, devChrome) {
  const key = `${outDir} ${typeof authPort === 'function' ? 'live' : authPort} ${devChrome ? 'inject' : 'plain'}`;

  if (!SERVER_OPTIONS.has(key)) {
    SERVER_OPTIONS.set(key, {
      middleware: [
        devAuthEmulator(authPort),
        // After the proxy, which answers its own prefixes and returns: the
        // emulator's pages are not this site's pages, and nothing rewrites them
        ...(devChrome ? [devInjectDevPorts(devChrome)] : []),
        devCleanUrls(outDir),
        devImageFallback(outDir),
      ],
      watch: [
        path.join(outDir, 'assets', 'css'),
        path.join(outDir, 'assets', 'js'),
      ],
    });
  }

  return SERVER_OPTIONS.get(key);
}

/**
 * Force a config reset on edits under the dirs `configureOmega`'s captured reads
 * (@omega.js/devkit/reads) record: layouts and `_includes` data are read at config
 * time, and Eleventy reuses one config unless a changed file asks for a reset; it runs
 * this first, arming the registration for the engine's scope. A dir inside cwd registers
 * its absolute and relative forms, the pair that delivers a packaged layer's events
 * (test/commands/dev/watch/rebuild.serial.test.js): never drop the relative form. One outside only
 * absolute, as a `../` target re-roots the watcher. Rescans go to `options.onRescans`.
 * @param {object} eleventyConfig
 * @param {object} [options]
 * @param {function} [options.onRescans] - (rescanTargets) => void, the rescan lane
 */
function registerTemplateWatchTargets(eleventyConfig, options) {
  reads.onNextScope((targets, rescans) => {
    for (const { dir } of targets) {
      const forms = isInside(process.cwd(), dir) ? new Set([dir, path.relative(process.cwd(), dir)]) : [dir];
      for (const form of forms) {
        eleventyConfig.addWatchTarget(form, { resetConfig: true });
      }
    }
    if (options && options.onRescans) options.onRescans(rescans);
  });
}

/**
 * The ASSET lane's source watchers: one recursive fs.watch per asset source dir
 * and the @omega.js/client dist, feeding ONE debounced rebuild. A css-only
 * change set hot-swaps the stylesheets; anything else rebuilds js and reloads.
 * @param {object} options
 * @param {string[]} options.dirs - the asset source dirs (existing ones only)
 * @param {string} [options.clientDist] - the resolved @omega.js/client dist dir
 * @param {function} options.build - (only) => Promise, the dev asset rebuild
 * @param {object} [options.manifest] - the LIVE manifest: a moved font preload or `js.imports` list folds in
 * @param {string} [options.manifestPath] - where that manifest is written, again on a fold
 * @returns {{ close: function }} the live watchers (tests close them)
 */
function watchAssetSources(options) {
  let timer = null;
  let pendingKinds = new Set();
  const kindOf = (file) => {
    if (/\.(scss|css)$/.test(file || '')) return 'css';
    if (/\.(js|mjs)$/.test(file || '')) return 'js';
    return 'other';
  };
  const schedule = (file) => {
    pendingKinds.add(kindOf(file));
    clearTimeout(timer);
    timer = setTimeout(() => {
      const kinds = pendingKinds;
      pendingKinds = new Set();
      const only = kinds.size === 1 && !kinds.has('other') ? kinds.values().next().value : undefined;
      options.build(only)
        .then((next) => {
          // The font preloads and `js.imports` are manifest CONTENT: a moved list
          // folds into the live manifest and the FILE is rewritten, so Eleventy
          // re-renders after this build, never racing it, and only on a change.
          if (options.manifest && options.manifestPath && refreshLiveManifest(options.manifest, next)) {
            writeJson(options.manifestPath, options.manifest);
          }
          logger.log(`Assets rebuilt (${only || 'all'}) — browser live-reloads${only === 'css' ? ' via css hot-swap' : ''}`);
        })
        .catch((error) => logger.error('Asset rebuild failed:', error));
    }, WATCH_DEBOUNCE_MS);
  };

  const watchers = options.dirs.map((dir) => fs.watch(dir, { recursive: true }, (event, file) => schedule(file)));

  // The client dist is the one watched root that gets REPLACED rather than
  // written into (its own `npm run prepare` deletes dist/ and writes it again),
  // so it registers replace-safe. Absent at boot (no client installed) → not
  // watched, the same existence rule the dirs above are filtered by.
  if (options.clientDist && fs.existsSync(options.clientDist)) {
    watchers.push(watchReplaceable(options.clientDist, schedule));
  }

  return {
    close: () => {
      clearTimeout(timer);
      watchers.forEach((watcher) => watcher.close());
    },
  };
}

/**
 * The ENV lane's watcher: every layer of the `.env` chain (company,
 * brand, this target) and each layer's `.env.<environment>` overlay. A change
 * reloads the cascade into `env`, and the log line names the FILE, never
 * a value. Resolution and watching live in @omega.js/devkit/env-watch, shared
 * with the desktop and extension dev lanes; this binds web's own target name.
 * @param {string} root - the target root
 * @param {object} [options]
 * @param {string} [options.environment] - the environment whose overlay counts (default: the one `env` names)
 * @param {object} [options.env] - the environment reloaded, the object the verb loaded (default: process.env)
 * @returns {{ inputs: Array<{ level: string, file: string }>, close: function }}
 */
function watchEnvSources(root, { environment, env } = {}) {
  return watchEnvChain({ projectDir: root, target: 'web', environment, env, log: (line) => logger.log(line) });
}

/**
 * A recursive fs.watch over a directory that may be REPLACED under it. A
 * handle is bound to the directory it was opened on: once that directory is
 * deleted, the handle is watching something the filesystem cannot resolve:
 * on some platforms it errors or closes, on others it stays quietly useless.
 * So: whenever the root is gone (an event that finds it missing, an `error`, a
 * `close` nobody asked for), drop the handle, probe until the directory is back,
 * watch the NEW one, and report the replacement as one change.
 * @param {string} dir - the directory to watch
 * @param {function} onChange - (file) => void, the same sink the plain watchers use
 * @returns {{ close: function }}
 */
function watchReplaceable(dir, onChange) {
  let watcher = null;
  let poll = null;
  let closed = false;

  const arm = () => {
    watcher = fs.watch(dir, { recursive: true }, (event, file) => {
      if (!fs.existsSync(dir)) return rearm();
      return onChange(file);
    });
    watcher.on('error', rearm);
    watcher.on('close', rearm);
  };

  // Arming the probe FIRST makes every re-entrant call (closing the handle
  // emits its own 'close') a no-op instead of a second interval.
  const rearm = () => {
    if (closed || poll) return;

    poll = setInterval(() => {
      if (!fs.existsSync(dir)) return;
      try {
        arm();
      } catch (error) {
        return; // replaced again between the probe and the watch — keep probing
      }
      clearInterval(poll);
      poll = null;
      onChange(dir);
    }, REARM_POLL_MS);

    const dead = watcher;
    watcher = null;
    if (dead) dead.close();
  };

  arm();

  return {
    close: () => {
      closed = true;
      clearInterval(poll);
      if (watcher) watcher.close();
    },
  };
}

/**
 * The RESCAN lane: a light watcher per recorded rescan dir that re-runs just the
 * capture whose input changed. Never a config reset: these dirs hold the brand's
 * CONTENT, and a reset would drag every page edit off the incremental lane.
 * It only makes diagnostics early; a render is fresh because the engine re-scans
 * on `eleventy.before`. A missing dir is skipped, since fs.watch cannot arm one.
 * Closing DROPS the queued re-run, which belongs to the previous build.
 * @param {Array<{ dir: string, rerun: function }>} targets - the recorded rescan union
 * @returns {Array<{ close: function }>} the live watchers (the caller closes them)
 */
function watchRescanTargets(targets) {
  return targets.filter((target) => fs.existsSync(target.dir)).map((target) => {
    let timer = null;
    const watcher = fs.watch(target.dir, { recursive: true }, () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        try {
          target.rerun();
        } catch (error) {
          logger.error('Rescan failed:', error);
        }
      }, RESCAN_DEBOUNCE_MS);
    });

    return {
      close: () => {
        clearTimeout(timer);
        watcher.close();
      },
    };
  });
}

/**
 * Serve the Firebase auth emulator THROUGH the site origin, so a redirect sign-in
 * completes despite browser storage partitioning (docs/web/index.md §
 * Development Workflow). The prefixes sit at the site ROOT because
 * connectAuthEmulator() discards any path on the URL it is given.
 * The target port is resolved PER REQUEST: a boot-time number would send sign-ins
 * to whatever emulator holds the classic 9099, a neighbouring project's included.
 * @param {number|function} [authPort] - the port, or a getter for the live one
 * @returns {function} connect-style middleware
 */
function devAuthEmulator(authPort) {
  const prefixes = ['/emulator', '/identitytoolkit.googleapis.com', '/securetoken.googleapis.com'];
  const resolvePort = () => (typeof authPort === 'function' ? authPort() : authPort) || CLASSIC_PORTS.auth;

  // Hop-by-hop framing headers belong to THIS connection, not the upstream's —
  // copying them makes Node chunk a body it is already re-chunking.
  const skipHeaders = new Set(['connection', 'keep-alive', 'transfer-encoding']);

  // setHeader + statusCode, never writeHead: Eleventy's response wrapper defers a
  // text/html writeHead and replays it after a piped write has flushed the real
  // headers, and that ERR_HTTP_HEADERS_SENT takes the whole dev server down. It
  // also keeps the live-reload script out of the OAuth handler.
  const answer = (res, status, headers) => {
    res.statusCode = status;
    for (const [name, value] of Object.entries(headers)) {
      if (!skipHeaders.has(name.toLowerCase())) {
        res.setHeader(name, value);
      }
    }
  };

  // The emulator deliberately binds 127.0.0.1 only, while the site listens on
  // every interface — proxying for a LAN client would silently remove that
  // safety property and hand the emulator's whole REST surface to the network.
  const isLoopback = (address) => address === '::1'
    || (address || '').startsWith('127.')
    || (address || '').startsWith('::ffff:127.');

  return (req, res, next) => {
    const pathname = (req.url || '').split('?')[0];

    if (!prefixes.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`))) {
      return next();
    }
    if (!isLoopback(req.socket?.remoteAddress)) {
      return next();
    }

    const port = resolvePort();
    const upstream = http.request({
      host: '127.0.0.1',
      port,
      method: req.method,
      path: req.url,
      headers: { ...req.headers, host: `127.0.0.1:${port}` },
    }, (upstreamRes) => {
      answer(res, upstreamRes.statusCode, upstreamRes.headers);
      upstreamRes.pipe(res);
    });

    // A website-only dev session (no emulator suite running) is an expected
    // external condition, not our bug: answer the auth call with a 502 that
    // names the port instead of hanging the request.
    upstream.on('error', (error) => {
      logger.error(`Auth emulator proxy: ${pathname} → :${port} failed (${error.message})`);
      answer(res, 502, { 'content-type': 'text/plain; charset=utf-8' });
      res.end(Buffer.from(`Auth emulator on port ${port} is not reachable`));
    });

    return req.pipe(upstream);
  };
}

/**
 * The dev map the build snapshot carries, as @omega.js/devkit writes it into
 * `build.js` (`self.OMEGA_BUILD_JSON.config.dev = {…};`): its own
 * statement on its own line, one compact JSON object or `null` on a build with
 * no local stack. The coupling to that writer is pinned by the served-file
 * test, which rewrites a REAL emitted build.js.
 */
const DEV_CHROME = /(\n?self\.OMEGA_BUILD_JSON\.config\.dev = )(?:\{.*\}|null)(?=;)/s;

/**
 * Serve-time dev-ports injection: `/build.js`, which every page and the service
 * worker load, goes out with the map of the stack running RIGHT NOW. The build
 * finishes long before the emulators publish their ports and nothing re-runs it,
 * so the baked map is stale by design; the file on disk stays as written.
 * It wraps `res.end`, the OUTER one: eleventy wrapped `res` before this chain ran.
 * @param {function} devChrome - the live dev-chrome getter (devPortsOption)
 * @returns {function} connect-style middleware
 */
function devInjectDevPorts(devChrome) {
  return (req, res, next) => {
    const url = String(req.url || '').split('?')[0];
    if (url !== '/build.js') return next();

    const end = res.end;

    res.end = (data, ...rest) => {
      const body = typeof data === 'string' ? data
        : (Buffer.isBuffer(data) ? data.toString('utf8') : null);

      if (body !== null) {
        const rewritten = body.replace(DEV_CHROME, (match, open) => `${open}${JSON.stringify(devChrome())}`);
        // The body length changes with the map, so the header the static
        // handler set for the file on disk has to move with it.
        if (res.setHeader && !res.headersSent) res.setHeader('content-length', Buffer.byteLength(rewritten));
        return end.call(res, rewritten, ...rest);
      }

      return end.call(res, data, ...rest);
    };

    return next();
  };
}

/**
 * Clean-URL resolution, the legacy serve.js contract: pages are flat `.html`
 * files with slash-free URLs, so `/signin` (and a stray `/signin/`) serves
 * `signin.html`. Mirrors production GitHub Pages, which resolves extensionless
 * paths against `.html` files natively.
 * @param {string} outDir
 * @returns {function} connect-style middleware
 */
function devCleanUrls(outDir) {
  const root = path.resolve(outDir);

  return (req, res, next) => {
    const [pathname, query] = (req.url || '').split('?');

    // A malformed percent-escape throws URIError — not a clean-URL
    // candidate, fall through to the static handler.
    let decoded;
    try {
      decoded = decodeURIComponent(pathname);
    } catch (e) {
      return next();
    }

    const clean = decoded.replace(/\/+$/, '');

    if (!clean) {
      return next();
    }

    // Legacy serve.js contract: rewrite only when the request doesn't hit a
    // real file but `<path>.html` exists. No extension sniffing — dotted
    // slugs (/updates/v1.0.0) are page URLs too.
    const original = path.resolve(root, `.${decoded}`);
    const resolved = path.resolve(root, `.${clean}.html`);
    if (
      resolved !== root && isInside(root, resolved)
      && jetpack.exists(original) !== 'file'
      && jetpack.exists(resolved) === 'file'
    ) {
      req.url = `${clean}.html${query ? `?${query}` : ''}`;
    }

    return next();
  };
}

/**
 * The dev website ORIGIN this run answers on: the ONE place protocol and port
 * are put together. Every consumer of "where the dev website is" derives
 * from this: site.url, the published ports file, and the page chrome.
 * @param {number} port - the resolved dev-server (public) port
 * @param {boolean} [https] - whether the public port speaks TLS (mkcert proxy)
 * @returns {string} the origin, protocol included
 */
function devWebsiteOrigin(port, https) {
  return `${https ? 'https' : 'http'}://localhost:${port}`;
}

/**
 * Dev builds link to THIS server, never the live site (legacy _config_dev.yml
 * url-override parity): site.url is the one root every absolute-URL surface
 * derives from — canonicals/og tags, omega_external, absolute_url, redirect
 * pages, nav — so pointing it at the local origin keeps every click in dev.
 * @param {object} siteData - the loaded site global (mutated)
 * @param {string} origin - the resolved dev website origin (devWebsiteOrigin)
 */
function applyDevSiteUrl(siteData, origin) {
  siteData.url = origin;
}

/**
 * Resolve the website port through the allocator. An explicit `--port`
 * flag or a config `ports.website` entry PINS the port (busy = hard error);
 * otherwise start from OMEGA_WEBSITE_PORT (a parent that already allocated)
 * or the classic 4000 and bump +1 while taken. The port is held until this process ends.
 * @param {string} root - the target root
 * @param {number|null} [flagPort] - the `--port` flag
 * @param {object} [options]
 * @param {object} [options.env] - the environment naming that port, and the config's (default: process.env)
 * @returns {Promise<{ port: number, wanted: number, bumped: boolean }>} `wanted`: where an unpinned port starts from
 */
async function resolveWebsitePort(root, flagPort, { env } = {}) {
  const configPin = flagPort ? null : loadPortPins(root, { env }).website;
  const pins = typeof configPin === 'number' ? { website: configPin } : {};

  const wanted = flagPort || websiteWantedPort(root, { env });
  const { ports, bumped } = await resolvePorts({ wanted: { website: wanted }, pins, hold: true });
  // The flag is no config pin, so a move off it is refused here, in the flag's own name
  if (flagPort && bumped.length > 0) throw takenPortError(flagPort, '--port');

  return { port: ports.website, wanted, bumped: bumped.length > 0 };
}

/**
 * The wanted (pre-allocator) website port: OMEGA_WEBSITE_PORT (a parent that
 * already allocated) or the classic 4000, plus this target's deterministic
 * offset (a brand's Nth web target wants base + its position among the web
 * targets, so N web targets dev side-by-side off the same base). Lenient like
 * loadPortPins: no config means no offset. `env` as resolveWebsitePort takes it.
 */
function websiteWantedPort(root, { env } = {}) {
  const base = envPort('website', { env }) || CLASSIC_PORTS.website;

  try {
    if (!hasOmegaConfig(root)) {
      return base;
    }
    const { config, name } = loadConfig(root, 'web', { env });
    return base + targetPortOffset(config, name);
  } catch (error) {
    return base;
  }
}

/**
 * Read explicit port pins from the consumer's config `ports` section.
 * Lenient: a missing/broken config means no pins, never a dev-loop failure.
 */
function loadPortPins(root, { env }) {
  try {
    if (!hasOmegaConfig(root)) {
      return {};
    }
    const config = loadConfig(root, 'web', { env }).config;
    return isPlainObject(config.ports) ? config.ports : {};
  } catch (error) {
    return {};
  }
}

/**
 * The `dev` chrome the engine bakes into every page, as a GETTER called per
 * render: a backend that booted after this server, or an emulator on bumped
 * ports, lands in the very next render. The website ORIGIN rides along because a
 * desktop/extension surface cannot derive the protocol from a port number.
 * @param {string} root - this target's root (its own ports file is skipped)
 * @param {number} port - the resolved website port
 * @param {string} origin - the resolved website origin (devWebsiteOrigin)
 * @returns {function} () => the dev chrome object
 */
function devPortsOption(root, port, origin) {
  return () => ({
    // The classic map from @omega.js/config is the FLOOR, under the sibling
    // backend's live ports and this server's own, so a page always receives a
    // COMPLETE map and @omega.js/client needs no copy of the defaults.
    ports: { ...CLASSIC_PORTS, ...readSiblingPorts(root), website: port },
    origin,
    authEmulatorProxy: true,
  });
}

/**
 * `--local` prelude: file:-install every @omega.js framework used anywhere in
 * this brand (all targets, walked up from cwd) from the local Omega monorepo,
 * then start the monorepo's src→dist watch as a session-scoped child.
 */
// Exposed for tests (the command function stays the main export)
module.exports.resolveWebsitePort = resolveWebsitePort;
module.exports.websiteWantedPort = websiteWantedPort;
module.exports.devPortsOption = devPortsOption;
module.exports.devServerOptions = devServerOptions;
module.exports.assetWatchDirs = assetWatchDirs;
module.exports.registerTemplateWatchTargets = registerTemplateWatchTargets;
module.exports.watchAssetSources = watchAssetSources;
module.exports.watchEnvSources = watchEnvSources;
module.exports.watchRescanTargets = watchRescanTargets;
module.exports.applyDevSiteUrl = applyDevSiteUrl;
module.exports.devWebsiteOrigin = devWebsiteOrigin;

async function linkBrandToMonorepo(stop, { env }) {
  const local = require('@omega.js/devkit/local');
  const monorepoRoot = local.resolveMonorepoRoot({ env });
  const brandRoot = local.findInstallRoot(process.cwd());
  logger.log(`Local mode: linking @omega.js packages from ${monorepoRoot}`);

  for (const targetDir of local.discoverTargets(brandRoot)) {
    await local.linkLocalPackages({ dir: targetDir, monorepoRoot, logger, env });
  }

  const watch = local.startMonorepoWatch({ monorepoRoot, logger, stop, env });

  // The same gate the brand-root boot uses: nothing reads a dist while a
  // prepare is still rewriting it, whether a fresh watch's initial pass or an
  // already-running watch's, read from its log. Awaited on BOTH branches.
  await watch.ready;
}
