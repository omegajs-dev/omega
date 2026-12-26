/**
 * `omega deploy`: the publish verb every target shares. Desktop's real flow is
 * `omega release`; this verb runs the local scaffold and the network precheck,
 * then hands over to it. `--dry-run` sends nothing.
 *
 * `--direct` is `omega publish --local` for THIS machine's platform, and it
 * never reaches the precheck. Only a human asks for it: a linked tree does not
 * select it, because that would take the CI lane from the brands that need it.
 */
const path = require('node:path');
const build = require('../build.js');
const logger = build.logger('deploy');
const attachLogFile = require('../utils/attach-log-file.js');
const { assertBrandVersion } = require('@omega.js/devkit/brand-version');
const { dryRunLine } = require('@omega.js/devkit/dry-run');
const { targetNameFromDir, releasesOn } = require('@omega.js/config');
const { ensureTarget } = require('./lib/ensure-target.js');
const { deployPrecheck } = require('./lib/deploy-precheck.js');
const { desktopPlatform } = require('../utils/platform.js');
const { runConsumerHook } = require('@omega.js/devkit/run-consumer-hook');

module.exports = async function (options) {
  options = options || {};
  const dryRun = options.dryRun;
  const { env } = options;
  const projectDir = process.cwd();

  // The whole verb goes to the target's own deploy log, from its first line.
  // `omega release` attaches the same path, a no-op when this verb already did,
  // and tees STACK, so a brand fan-out's log gets the same lines.
  attachLogFile(path.join(projectDir, 'logs', 'deploy.log'), { env });

  // The production config is read here first, on every lane, a dry run
  // included: a config the check refuses stops here, before the scaffold writes,
  // the hook runs or a secret is sent.
  const config = build.getConfig({ env });

  // The local scaffold, idempotent and quiet on a converged target. Nothing
  // COPIES signing material: the tree is read in place and the env load derived
  // the paths to it.
  await ensureTarget({ projectDir, log: (line) => logger.log(line), warn: (line) => logger.warn(line), env });

  // A target whose version drifted from the brand root's is refused BEFORE the
  // precheck: it must not push its secrets and dispatch a build of the wrong
  // number. A read, so every lane reaches it (`--direct`, `--dry-run`).
  assertBrandVersion({ dir: projectDir });

  // The consumer's pre-deploy hook, on BOTH lanes and before anything is
  // published. A dry run skips it: a hook may act on the world, and a dry run
  // promises to send nothing.
  if (dryRun) {
    logger.log(dryRunLine('run the hook deploy/pre, if the brand has one'));
  } else {
    // The one ctx shape every OMEGA hook takes, `{ build, projectRoot, mode }`,
    // and a deploy's mode is PRODUCTION: what it is about to publish is a release.
    await runConsumerHook('deploy/pre', { build, projectRoot: projectDir, mode: 'production' });
  }

  // The direct lane, for this machine's platform only: a `--platforms` naming
  // anything else is refused, never silently built for the host. It sits BEFORE
  // the precheck, which belongs to the CI lane: a local deploy must not push
  // this target's signing certs into Actions secrets on the way past.
  if (options.direct) {
    const platform = directPlatform(options.platforms || options.platform);

    if (dryRun) {
      logger.log(dryRunLine(`run omega publish --local on this computer (${platform})`));
      return;
    }

    const publishes = releasesOn(config);
    logger.log(`Building ${publishes ? '+ publishing ' : ''}LOCALLY for ${platform} (signing credentials must be available on this machine)...`);
    const record = () => require('@omega.js/devkit/deploy-record').recordDeploy({ dir: process.cwd(), target: targetNameFromDir(process.cwd()) || 'desktop', detail: { method: 'direct' } });
    try {
      await require('./publish.js')({ ...options, local: true });
    } catch (error) {
      // A stop lets a release under way finish: it went out all the same
      if (error.finished) record();
      throw error;
    }
    record();
    return logger.log(publishes ? `Deployed from the LOCAL publish (${platform}).` : `Built LOCALLY (${platform}), published nothing: releases are off.`);
  }

  // The CI lane needs the remote side right (its secrets, its repos). A DRY RUN
  // runs the precheck too: every step is a read or a plan under `dryRun`, so the
  // preview is the real one, refusals included.
  await deployPrecheck({ projectDir, options, logger, dryRun, env });

  // The dispatch lane, dry or not, is `omega release`: ONE call site on this
  // target, so the previewed plan is the very one a real run sends, with the
  // ref and the snapshot sha threaded exactly the same way.
  return require('./release.js')(options);
};

// What a `--platforms` value may say for each host, in OMEGA's own vocabulary
// the platform NAME comes from the one translation point, and these are
// the spellings the flag accepts for it. The workflow's `platforms` input speaks
// the same three words.
const HOST_PLATFORMS = {
  mac: { accepts: ['mac'] },
  windows: { accepts: ['windows'] },
  linux: { accepts: ['linux'] },
};

/**
 * The platform a `--direct` deploy builds: this machine's, and only this
 * machine's. Electron cross-building (a signed Windows installer from a mac, a
 * DMG from linux) is what the CI matrix exists for, so a `--platforms` naming
 * anything but the host is an ERROR: building the host's platform instead
 * would publish an artifact nobody asked for.
 *
 * @param {string} [platforms] - The `--platforms`/`--platform` value ('all', 'mac,linux', …).
 * @param {string} [platform] - The host platform (defaults to process.platform).
 * @returns {string} The host platform's workflow name ('mac' | 'windows' | 'linux').
 * @throws {Error} When `platforms` names anything the host cannot build.
 */
function directPlatform(platforms, platform) {
  const name = desktopPlatform(platform || process.platform);
  const host = name && HOST_PLATFORMS[name];

  if (!host) {
    throw new Error(`Unsupported host platform for \`omega deploy --direct\`: ${platform || process.platform}. Dispatch the CI build instead (\`omega deploy\`).`);
  }

  const asked = String(platforms || name).toLowerCase().split(',').map((value) => value.trim()).filter(Boolean);
  const foreign = asked.filter((value) => !host.accepts.includes(value));

  if (foreign.length > 0) {
    throw new Error(`\`omega deploy --direct\` builds on THIS machine, so it can only build ${name}: ${foreign.join(', ')} ${foreign.length === 1 ? 'is' : 'are'} CI-only. Run \`omega deploy\` (no --direct) to build every platform on the runners.`);
  }

  return name;
}

module.exports.directPlatform = directPlatform;
