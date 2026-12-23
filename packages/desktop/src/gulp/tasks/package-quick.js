// Quick local package: a runnable app dir for the host platform + arch only, with
// NO installer, NO universal binary, NO notarization (~30s vs ~3min for the full
// `package`). Code signing still runs when the cert is available.
//
// It calls electron-builder.build() itself, so the target overrides hold for this
// run only and dist/electron-builder.yml is never changed.

const path    = require('path');
const jetpack = require('fs-jetpack');
const yaml    = require('js-yaml');
const { shownFile } = require('@omega.js/devkit/typed-path');
const build = require('../../build.js');

const logger = build.logger('package-quick');

module.exports = function packageQuick(done) {
  const projectRoot = process.cwd();
  const configPath  = path.join(require('../../utils/dist-root.js')(projectRoot), 'electron-builder.yml');

  if (!jetpack.exists(configPath)) {
    return done(new Error(`Missing ${configPath}. Run gulp/build-config first.`));
  }

  let builder;
  try {
    builder = require('electron-builder');
  } catch (e) {
    return done(new Error(`Could not resolve electron-builder: ${e.message}`));
  }

  // Load the materialized config + override target lists for fast/dir output.
  const baseConfig = yaml.load(jetpack.read(configPath));

  baseConfig.mac = baseConfig.mac || {};
  baseConfig.mac.target = ['dir'];
  baseConfig.mac.notarize = false;

  baseConfig.win = baseConfig.win || {};
  baseConfig.win.target = ['dir'];

  baseConfig.linux = baseConfig.linux || {};
  baseConfig.linux.target = ['dir'];

  // Null, never a missing key: with no key electron-builder guesses a repo from the
  // token and the git remote. This build publishes nowhere and holds no update feed.
  baseConfig.publish = null;

  // Strip afterSign — no notarization on quick builds.
  delete baseConfig.afterSign;

  // Pick host platform + host arch.
  const platform = process.platform;          // 'darwin' | 'win32' | 'linux'
  const arch     = process.arch;              // 'arm64'  | 'x64'

  const opts = {
    config: baseConfig,
    publish: 'never',
  };

  // Map host to electron-builder's targets parameter.
  const targets = {};
  if (platform === 'darwin') {
    targets.mac = builder.Platform.MAC.createTarget('dir', builder.Arch[arch] || builder.Arch.x64);
  } else if (platform === 'win32') {
    targets.win = builder.Platform.WINDOWS.createTarget('dir', builder.Arch[arch] || builder.Arch.x64);
  } else if (platform === 'linux') {
    targets.linux = builder.Platform.LINUX.createTarget('dir', builder.Arch[arch] || builder.Arch.x64);
  } else {
    return done(new Error(`Unsupported host platform: ${platform}`));
  }

  // electron-builder.build accepts `targets` as a Map<Platform, Map<Arch, string[]>>.
  // The createTarget() helper returns that structure for one platform; merge them into
  // the opts when more than one is desired (we only build one here, for the host).
  opts.targets = Object.values(targets)[0];

  logger.log(`Quick-packaging for ${platform}-${arch} (--dir, no installer, no notarize)...`);

  builder.build(opts)
    .then((artifacts) => {
      const list = (artifacts || []).map((a) => shownFile(a));
      logger.log(`Produced ${list.length} artifact(s):`);
      list.forEach((a) => logger.log(`  • ${a}`));

      // Print the runnable path explicitly — it's what the user actually wants.
      const runnable = list.find((a) => a.endsWith('.app') || a.endsWith('.exe') || (!path.extname(a) && a.includes('linux-unpacked')));
      if (runnable) {
        logger.log('');
        logger.log(`▶ Launch:  open "${runnable}"`);
      }
      done();
    })
    .catch((e) => {
      logger.error(`electron-builder failed: ${e.message}`);
      done(e);
    });
};
