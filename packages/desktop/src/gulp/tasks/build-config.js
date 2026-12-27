// Generate dist/electron-builder.yml entirely from @omega.js/desktop defaults + the consumer's
// config/omega.json5. The consumer NEVER ships an electron-builder.yml: a fork of our
// defaults would miss every packaging change made here.
//
// The override for a genuine special case is the `electronBuilder` block under
// targets.desktop in omega.json5, deep-merged onto the defaults.

const path    = require('path');
const jetpack = require('fs-jetpack');
const yaml    = require('js-yaml');
const { deepMerge, FORMATS, enabledFormats, desktopArtifactName, sanitizeProductName, snapName, formatKeysSet, releasesRepo, releasesOn, repoMissing, findBrandRoot } = require('@omega.js/config');
const { isPlainObject } = require('@omega.js/config/merge');
const { PUBLISHING_WALK } = require('@omega.js/devkit/ship-plan');
const build = require('../../build.js');
const { desktopPlatform } = require('../../utils/platform.js');

const { writeMacEntitlements } = require('../../lib/sign-helpers/entitlements.js');
const { resolveAndCopy }       = require('../../lib/sign-helpers/resolve-icons.js');

const logger = build.logger('build-config');

module.exports = function buildConfig(done) {
  Promise.resolve().then(async () => {
    const projectRoot = process.cwd();
    const distRoot    = require('../../utils/dist-root.js')(projectRoot);
    const distPath    = path.join(distRoot, 'electron-builder.yml');

    const config      = build.getConfig();
    const startupMode = config.startup?.mode || 'normal';

    // 1. Generate entitlements.mac.plist into dist/config/. Consumer overrides live at
    // `platforms.mac.entitlements` (an object map of plist key → value, with `null` to
    // remove an @omega.js/desktop default). Top-level `entitlements.mac` is not read.
    const entitlementsPath = writeMacEntitlements(distRoot, config.platforms?.mac?.entitlements);
    logger.log(`wrote ${entitlementsPath}`);

    // 2. Resolve + copy icons into dist/config/icons/. The brand root (null for a
    // framework used alone) lets the app slot fall to the brand's brandmark.
    const emDefaultsRoot = path.join(__dirname, '..', '..', 'defaults', 'config');
    const brandRoot = findBrandRoot(projectRoot);
    const icons = await resolveAndCopy({ config, projectRoot, distRoot, emDefaultsRoot, brandRoot });
    logger.log(`resolved icons: mac=${Object.keys(icons.mac).length}, windows=${Object.keys(icons.windows).length}, linux=${Object.keys(icons.linux).length}`);

    // Build the full config object from @omega.js/desktop defaults + consumer overrides.
    let builderConfig = baseConfig(config, { entitlementsPath, icons, distRoot, projectRoot });

    // Pin the exact electron version: electron-builder refuses semver ranges and
    // looks in the project dir's node_modules only, and in a brand monorepo
    // electron hoists to the workspace root. So the INSTALLED one is resolved
    // from the framework's own module context.
    try {
      builderConfig.electronVersion = require('electron/package.json').version;
      logger.log(`electronVersion → ${builderConfig.electronVersion} (resolved from the installed electron)`);
    } catch (error) {
      logger.log('electronVersion not injected (electron unresolved) — electron-builder falls back to its own detection');
    }

    // LSUIElement=true launches the app with no dock icon and no Cmd+Tab entry;
    // the icon appears when a window shows (window-manager._ensureDockVisible).
    // Without the plist key a hidden login launch flashes the dock: the bounce
    // starts before any JS, so dock.hide() is too late.
    if (shouldInjectLSUIElement(config)) {
      builderConfig.mac = builderConfig.mac || {};
      builderConfig.mac.extendInfo = builderConfig.mac.extendInfo || {};
      builderConfig.mac.extendInfo.LSUIElement = true;
      logger.log(`${startupMode === 'hidden' ? 'startup.mode' : 'startup.openAtLogin.mode'}=hidden → injected mac.extendInfo.LSUIElement=true`);
    }

    // Inject `publish` from config, null included. This is the feed URL
    // electron-updater bakes into the shipped app, so it comes from the config alone.
    const publish = publishConfig(config);
    builderConfig.publish = publish;
    if (publish) {
      logger.log(`releases → publish block: github ${publish.owner}/${publish.repo}`);
    } else if (releasesOn(config)) {
      logger.warn(`Could not address the releases repo; writing publish: null, so nothing publishes. ${repoMissing('releases')}`);
    }

    // Inject the two notarize hooks (the .app, then each .dmg).
    for (const [hook, file] of Object.entries(notarizeHooks())) {
      builderConfig[hook] = file;
      logger.log(`${hook} → ${file}`);
    }

    // Apply consumer overrides last so they win.
    if (isPlainObject(config.electronBuilder)) {
      builderConfig = deepMerge(builderConfig, config.electronBuilder);
      logger.log('Applied electronBuilder overrides from omega.json5');
    }

    // The deb target's metadata, checked AFTER the overrides so a consumer that
    // spells `linux.maintainer` itself passes.
    assertLinuxPackageMetadata(builderConfig);

    // Serialize to YAML and write.
    const yml = yaml.dump(builderConfig, { lineWidth: -1, noRefs: true });
    jetpack.write(distPath, yml);
    logger.log(`wrote ${distPath} (mode=${startupMode})`);
  }).then(() => done(), done);
};

// OMEGA's format words → electron-builder's target names. THE one point
// where the foreign spelling is used: `appimage` is `AppImage` to
// electron-builder, and its per-target config block is `appImage` again.
const BUILDER_TARGETS = {
  dmg:      'dmg',
  nsis:     'nsis',
  deb:      'deb',
  appimage: 'AppImage',
  snap:     'snap',
};

// A platform's install-knob block. `platforms.<platform>: false` (the whole
// platform dropped) and an absent block read the same here: defaults, and no
// target, because enabledFormats already said it ships nothing.
function platformBlock(declaration) {
  return isPlainObject(declaration) ? declaration : {};
}

// `app.category` is one of these keys; each maps to the mac UTI and the Linux freedesktop category.
// macOS: https://developer.apple.com/library/archive/documentation/General/Reference/InfoPlistKeyReference/Articles/LaunchServicesKeys.html#//apple_ref/doc/uid/TP40009250-SW8
// Linux: https://specifications.freedesktop.org/menu-spec/latest/apa.html
const CATEGORY_MAP = {
  'productivity':    { mac: 'public.app-category.productivity',        linux: 'Utility' },
  'developer-tools': { mac: 'public.app-category.developer-tools',     linux: 'Development' },
  'utilities':       { mac: 'public.app-category.utilities',           linux: 'Utility' },
  'media':           { mac: 'public.app-category.entertainment',       linux: 'AudioVideo' },
  'social':          { mac: 'public.app-category.social-networking',   linux: 'Network' },
  'network':         { mac: 'public.app-category.business',            linux: 'Network' },
};

function resolveCategory(category) {
  return CATEGORY_MAP[category] || CATEGORY_MAP.productivity;
}

// Substitute the {YEAR} token in a copyright string with the current UTC year. Idempotent
// when no token is present. Called at YAML generation time so the year stays current
// across releases without consumers ever editing config.
function expandYear(str) {
  if (typeof str !== 'string') return str;
  return str.replace(/\{YEAR\}/g, String(new Date().getUTCFullYear()));
}

// The name of the parent company a brand credits: the resolved company.name
// when the loader's company.credit says there is one. Null otherwise.
function parentCompany(config) {
  return config.company?.credit ? config.company.name : null;
}

// The copyright when config sets none: from the BRAND, never a hardcoded
// company, crediting the parent in the footer's wording.
function defaultCopyright(config) {
  const brand = config.brand.name;
  if (!brand) return '© {YEAR}';
  const parent = parentCompany(config);
  return parent ? `© {YEAR} ${brand} by ${parent}` : `© {YEAR}, ${brand}`;
}

// @omega.js/desktop's canonical electron-builder config. `extras` carries the
// resolved icon paths + entitlements path from the build-config task; without it
// the paths are project-relative defaults that may not exist on disk.
function baseConfig(config, extras = {}) {
  // Seed `app` + `brand` so callers (including tests passing bare {}) can deref without
  // optional-chaining at every site. Matches build.getConfig()'s own seeding.
  config.app   = config.app   || {};
  config.brand = config.brand || {};

  // build.getConfig() derives appId from the brand url/id; the literal here
  // only backstops bare test configs.
  const appId       = config.app.appId       || 'app.omega.consumer';
  const productName = config.app.productName || 'App';
  const copyright   = expandYear(config.app.copyright || defaultCopyright(config));

  // Generic category → per-platform values via lookup table. Default 'productivity' is
  // a safe baseline that fits ~80% of business + utility apps.
  const category   = resolveCategory(config.app.category || 'productivity');
  const languages  = Array.isArray(config.app.languages) ? config.app.languages : ['en'];
  const darkModeSupport = config.app.darkModeSupport !== false;  // default true

  // What this brand SHIPS: `platforms.<mac|windows|linux>.formats.<format>`,
  // where presence is the switch and every format defaults ON. BUILDER_TARGETS
  // is the one place a format becomes electron-builder's spelling of it.
  const shipped = enabledFormats(config, 'desktop');
  const ships = (platform, format) => shipped.some((entry) => entry.platform === platform && entry.format === format);
  const formatOptions = (platform, format) => shipped.find((entry) => entry.platform === platform && entry.format === format)?.options || {};

  // Per-platform config blocks (the install knobs beside `formats`). Each is
  // fully optional: every key has a default. A platform switched off with
  // `false` reads as an empty block here and ships no target below.
  const macTargetCfg   = platformBlock(config.platforms?.mac);
  const winTargetCfg   = platformBlock(config.platforms?.windows);
  const linuxTargetCfg = platformBlock(config.platforms?.linux);

  const macArch   = Array.isArray(macTargetCfg.arch)   && macTargetCfg.arch.length   ? macTargetCfg.arch   : ['universal'];
  const winArch   = Array.isArray(winTargetCfg.arch)   && winTargetCfg.arch.length   ? winTargetCfg.arch   : ['x64', 'ia32'];
  const linuxArch = Array.isArray(linuxTargetCfg.arch) && linuxTargetCfg.arch.length ? linuxTargetCfg.arch : ['x64'];

  // The arch sets the versionless names can spell, checked HERE, the
  // last moment a colliding build is still fixable.
  assertArchRules({ mac: macArch, linux: linuxArch }, extras);

  // NSIS installer UX. Defaults match Slack/Discord-style "no friction" install:
  // one-click (no wizard), shortcut everywhere, launch on finish, per-user.
  const nsisOneClick           = winTargetCfg.oneClick !== false;
  const nsisDesktopShortcut    = winTargetCfg.desktopShortcut !== false;
  const nsisStartMenuShortcut  = winTargetCfg.startMenuShortcut !== false;
  const nsisRunAfterFinish     = winTargetCfg.runAfterFinish !== false;
  const nsisPerMachine         = winTargetCfg.perMachine === true;

  // Snap publishing rides the declaration like every other format
  // (`platforms.linux.formats.snap`, on unless dropped with `false`), and its
  // settings live inside it. The config always names it; the tasks that make
  // installers refuse without its login (assertStoreLogins), never this one.
  const snapCfg = formatOptions('linux', 'snap');
  const snapShips = ships('linux', 'snap');

  const { entitlementsPath, icons, distRoot, projectRoot } = extras;
  // Paths in dist/electron-builder.yml must be project-relative because electron-builder
  // resolves them against the cwd it was invoked from (which is projectRoot, not distRoot).
  // Falling back to distRoot for older callers, but projectRoot is correct.
  const rel = (abs) => {
    if (!abs) return abs;
    if (projectRoot) return path.relative(projectRoot, abs);
    if (distRoot)    return path.relative(distRoot, abs);
    return abs;
  };

  // Artifact filenames follow @omega.js/config's rule, shared with the website's
  // download URLs. No version in them, so `/releases/latest/download/<asset>` is
  // a link that never changes; and the productName is sanitized, because
  // electron-builder keeps its spaces and NSIS output turns them into dots.
  const safeProductName = sanitizeProductName(productName);

  // The two facts the .deb target requires. electron-builder reads the homepage
  // off the app's package.json, never its own config, so it goes in through
  // `extraMetadata`. Missing, they fail the deb LATE, after the AppImage has
  // published: assertLinuxPackageMetadata below names an absent one first.
  const homepage = trimmed(config.brand.url);
  const supportEmail = trimmed(config.brand.contact?.email);
  const maintainer = supportEmail ? `${config.brand.name || productName} <${supportEmail}>` : '';

  // The target lists, straight off the declaration: a format ships because the
  // brand declared it.
  const linuxTargets = shipped
    .filter((entry) => entry.platform === 'linux')
    .map((entry) => ({ target: BUILDER_TARGETS[entry.format], arch: linuxArch }));

  // mac ships the dmg the site links plus the auto-update ZIP electron-updater
  // fetches from the feed. The zip is NOT a declared format (nobody links it),
  // so it rides the dmg leg: no dmg, no mac build at all.
  const macTargets = ships('mac', 'dmg')
    ? [{ target: 'dmg', arch: macArch }, { target: 'zip', arch: macArch }]
    : [];

  const winTargets = shipped
    .filter((entry) => entry.platform === 'windows')
    .map((entry) => ({ target: BUILDER_TARGETS[entry.format], arch: winArch }));

  const out = {
    appId,
    productName,
    copyright,

    // Merged into the app's package.json for the build: the only way to hand
    // electron-builder a homepage, which the .deb target requires.
    ...(homepage ? { extraMetadata: { homepage } } : {}),

    directories: {
      output:         'release',
      buildResources: 'config',        // the target's own config/, never dist/config/
    },

    files: [
      '**/*',
      '!**/*.map',
      '!.env',
      '!.env.*',
      '!**/*.env',
      // On a runner the certificate and the notarization key lie in config/certs/.
      '!config/**',
      // Exclude project logs/ — gulp writes dev.log here during build, which
      // (a) shouldn't ship to end users, and (b) breaks @electron/universal's
      // merge step ("Can't reconcile two non-macho files logs/dev.log") when
      // the file content differs between the x64 and arm64 builds.
      '!logs/**',
      '!**/logs/**',
      // Scratch and state dirs are never app content: the boot runner's
      // .omega/test-app holds symlinks the packager would follow. Root-anchored,
      // because these exist only at the target root. src/ stays IN: the runtime
      // reads src/integrations/* from the app root.
      '!.omega/**',
      '!.claude/**',
      '!.temp/**',
      '!.cache/**',
      '!.gh-runners/**',
      '!test/**',
      // Nothing of the DEV panel ships: the brand's sections, and the page and script a
      // development build leaves in dist/. Nor does this list, which only the packager reads.
      '!src/integrations/dev-palette/**',
      '!dist/views/dev-palette/**',
      '!dist/assets/js/components/dev-palette.*',
      '!dist/electron-builder.yml',
    ],

    asar: true,

    mac: {
      category:          category.mac,
      electronLanguages: languages,
      darkModeSupport:   darkModeSupport,
      // Universal binary — one .dmg + one .zip that runs on both Intel and Apple
      // Silicon. Trade-off: ~2x file size (~225MB vs ~117MB single-arch), ~2x mac
      // build time (electron-builder builds both archs then stitches them with lipo).
      // Win: one user-facing download, no "which one do I pick?" choice for end users.
      target: macTargets,
      hardenedRuntime:    true,
      gatekeeperAssess:   false,
      notarize: false,   // notarization runs via afterSign hook
      // The FALLBACK for mac targets with no name of their own, which is the
      // auto-update .zip (the feed names it, nobody links it). No ${arch}:
      // nothing appends one back, so assertArchRules refuses a non-universal
      // mac build.
      artifactName: `${safeProductName}-mac.\${ext}`,
    },

    dmg: {
      artifactName: desktopArtifactName(productName, 'mac', 'dmg'),
      // Signed with the same Developer ID identity as the app: Gatekeeper
      // assesses a downloaded image by its OWN signature (the notarize-artifacts
      // hook's `--context context:primary-signature`), and electron-builder
      // leaves the image unsigned unless told.
      sign: true,
    },

    win: {
      target: winTargets,
      signtoolOptions: {
        signingHashAlgorithms: ['sha256'],
      },
      legalTrademarks: copyright,
    },

    nsis: {
      // ONE installer for every winArch (electron-builder merges them), which
      // is why the name carries no arch: it is the file `/download/windows/nsis`
      // hands over.
      artifactName:            desktopArtifactName(productName, 'windows', 'nsis'),
      oneClick:                nsisOneClick,
      perMachine:              nsisPerMachine,
      // `createDesktopShortcut: 'always'` ensures the icon is created even when the
      // installer detects an upgrade (electron-builder's default is 'never' on upgrade).
      createDesktopShortcut:   nsisDesktopShortcut ? 'always' : false,
      createStartMenuShortcut: nsisStartMenuShortcut,
      runAfterFinish:          nsisRunAfterFinish,
      // Standard wizard mode: let the user pick install dir; one-click skips this.
      allowToChangeInstallationDirectory: !nsisOneClick,
    },

    linux: {
      target:       linuxTargets,
      category:     category.linux,
      ...(maintainer ? { maintainer } : {}),
      // The FALLBACK, which only the snap reaches — deb and AppImage are the
      // two published artifacts and carry their own names below. The snap is
      // never a release asset (the Snap Store publishes it), so it keeps ${arch}.
      artifactName: `${safeProductName}-linux-\${arch}.\${ext}`,
    },

    // The two linux artifacts the site links, each its own name (they share
    // linux.artifactName otherwise, and one template cannot say both). One
    // target apiece, so these are the finished filenames, not templates.
    deb: {
      artifactName: desktopArtifactName(productName, 'linux', 'deb'),
    },

    appImage: {
      artifactName: desktopArtifactName(productName, 'linux', 'appimage'),
    },
  };

  // Snap-specific block, only emitted when the snap ships. electron-builder
  // names the snap after the linux executable, so that is where the name the
  // publishing walk registers and the site links (snapName) is pinned.
  if (snapShips) {
    // Only a bare test config has no brand id: the validator requires one
    const name = snapName(config);
    if (name) out.linux.executableName = name;
    out.snap = {
      confinement: snapCfg.confinement || 'strict',
      grade:       snapCfg.grade       || 'stable',
      autoStart:   snapCfg.autoStart !== false,
      publish:     {
        provider: 'snapStore',
        channels: Array.isArray(snapCfg.channels) && snapCfg.channels.length ? snapCfg.channels : ['stable'],
      },
    };
  }

  if (Array.isArray(config.fileAssociations) && config.fileAssociations.length > 0) {
    out.fileAssociations = config.fileAssociations;
  }

  // The link types of every package: the brand's own, then each one it adds. A Mac opens
  // only a type its Info.plist lists, and Linux one its .desktop file does; the Windows
  // installer takes no list, so lib/protocol.js registers there when the app starts.
  const protocols = [
    // Only a bare test config has no brand id: the validator requires one
    ...(config.brand.id ? [{ name: productName, schemes: [config.brand.id] }] : []),
    ...(config.protocols || []),
  ];
  if (protocols.length > 0) {
    out.protocols = protocols;
  }

  // Wire entitlements.
  if (entitlementsPath) {
    out.mac.entitlements        = rel(entitlementsPath);
    out.mac.entitlementsInherit = rel(entitlementsPath);
  }

  // Wire icons. electron-builder resolves these as paths relative to the cwd it was invoked from (projectRoot).
  if (icons?.mac?.app)  out.mac.icon   = rel(icons.mac.app);
  if (icons?.mac?.dmg)  out.dmg.background = rel(icons.mac.dmg);
  if (icons?.windows?.app) out.win.icon  = rel(icons.windows.app);
  if (icons?.linux?.app)   out.linux.icon = rel(icons.linux.app);

  return out;
}

/**
 * The arch rules the arch-less artifact names impose: two linux archs write over
 * one deb name, and a non-universal mac build ships under a name that says
 * `universal`. Windows is exempt: NSIS merges every arch into ONE installer.
 * A build/publish run refuses, any other mode warns.
 *
 * @param {object} arch - The resolved per-platform arch lists (`{ mac, linux }`).
 * @param {object} [options]
 * @param {object} [options.mode] - The build module's mode (`{ build, publish, … }`).
 * @param {object} [options.logger] - Logger with `warn` (default: this task's).
 * @throws {Error} in build/publish mode, naming the offending config key.
 */
function assertArchRules(arch, options) {
  options = options || {};
  const mode = options.mode || build.getMode();
  const warn = (options.logger || logger).warn.bind(options.logger || logger);

  const violations = [];
  if (arch.mac.length !== 1 || arch.mac[0] !== 'universal') {
    violations.push(`platforms.mac.arch (${arch.mac.join(', ')}) — the mac artifact is named \`-mac-universal\`, so a non-universal build ships mislabelled`);
  }
  if (arch.linux.length > 1) {
    violations.push(`platforms.linux.arch (${arch.linux.join(', ')}) — the deb and the AppImage carry ONE name each, so the second arch overwrites the first`);
  }
  if (violations.length === 0) return;

  const message = `The versionless artifact names cannot spell this build's arch set: ${violations.join('; ')}. `
    + 'They support a universal mac and a single linux arch (windows is unaffected — NSIS merges every arch into one installer); '
    + 'per-arch names are a future additive change.';

  if (mode.build || mode.publish) {
    throw new Error(message);
  }

  warn(message);
}

/**
 * Refuse to make installers for a platform that ships a `store` format whose
 * own keys are not all set. The `package` and `release` tasks call it first:
 * electron-builder builds the HOST platform only, so a Linux run with the snap
 * on and no snap login fails naming both, and a mac or Windows run goes on.
 * A plain build, a dev run and a test boot make no installer and never call it.
 * @param {object} config - The resolved desktop config.
 * @param {object} [options] - `platform` (Node's word, default: the host's)
 *   and `env` (default: process.env).
 * @throws {Error} naming each format and its keys.
 */
function assertStoreLogins(config, { platform: hostPlatform, env = process.env } = {}) {
  const platform = desktopPlatform(hostPlatform);

  const unset = enabledFormats(config, 'desktop').filter((entry) => entry.platform === platform
    && FORMATS.desktop[entry.platform][entry.format].kind === 'store'
    && !formatKeysSet('desktop', entry.platform, entry.format, env));
  if (unset.length === 0) return;

  const lines = unset.map((entry) => {
    const spec = FORMATS.desktop[entry.platform][entry.format];
    return `platforms.${entry.platform}.formats.${entry.format} (on by default until set to false) publishes to the ${spec.label} and needs ${spec.requires.join(', ')}, which is not set`;
  });
  throw new Error(`This ${platform} run cannot make its installers: ${lines.join('; ')}. `
    + `Run \`${PUBLISHING_WALK}\` (it asks for the key and saves it), or set the format to \`false\`.`);
}

/**
 * The electron-builder `publish` value. Config-only on purpose: the address is
 * baked into the app and polled by every installed copy forever, and a git
 * remote can name the repo the target is NESTED in, a feed that 404s.
 * @param {object} config - The resolved desktop config.
 * @returns {object|null} Null with releases off or no address, never half of one:
 *   electron-builder's word for "publish nowhere". A MISSING key makes it guess a
 *   repo from the token and the git remote, so the caller always writes this.
 */
function publishConfig(config) {
  if (!releasesOn(config)) {
    return null;
  }

  const releases = releasesRepo(config);
  if (!releases) {
    return null;
  }

  return { provider: 'github', owner: releases.owner, repo: releases.name, releaseType: 'release' };
}

// `afterSign` notarizes the .app, `artifactBuildCompleted` each .dmg: a user's
// Mac assesses the image first, and the app's ticket is not stapled to it. Never
// `afterAllArtifactBuild`: it fires after every upload is queued, so a proof
// there ships an unstapled image.
function notarizeHooks() {
  return {
    afterSign: require.resolve('@omega.js/desktop/hooks/notarize'),
    artifactBuildCompleted: require.resolve('@omega.js/desktop/hooks/notarize-artifacts'),
  };
}

// Whether the packaged app gets LSUIElement=true in Info.plist. True for
// hidden-mode apps AND for normal-mode apps whose login launch is hidden —
// the dock bounce is a native animation that starts before any JS runs, so
// runtime dock.hide() can never fully suppress it.
function shouldInjectLSUIElement(config) {
  return config?.startup?.mode === 'hidden'
    || config?.startup?.openAtLogin?.mode === 'hidden';
}

// A config string with something in it, else ''. Never `undefined` leaking into
// a rendered YAML value.
function trimmed(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * Refuse to write a config whose .deb target cannot build. electron-builder
 * fails on a missing homepage or maintainer at PACKAGE time, one target into the
 * linux run and after the AppImage has uploaded; this says the same thing at
 * config time, naming the omega.json5 key to set.
 *
 * @param {object} builderConfig - The composed electron-builder config.
 */
function assertLinuxPackageMetadata(builderConfig) {
  const targets = (builderConfig.linux?.target || []).map((entry) => (typeof entry === 'string' ? entry : entry?.target));
  if (!targets.includes('deb')) {
    return;
  }

  const missing = [];
  if (!builderConfig.extraMetadata?.homepage) {
    missing.push('brand.url (the .deb needs a project homepage)');
  }
  if (!builderConfig.linux?.maintainer) {
    missing.push('brand.contact.email (the .deb needs a package maintainer)');
  }

  if (missing.length === 0) {
    return;
  }

  throw new Error(`The linux .deb target cannot be built from this config. Set in config/omega.json5: ${missing.join('; ')}. A brand that genuinely has neither can spell targets.desktop.electronBuilder.linux.maintainer and .extraMetadata.homepage directly.`);
}

// Exported for tests. deepMerge is @omega.js/config's: objects merge per-key, arrays REPLACE
// (consumer `mac.target: [...]` fully replaces ours, never concatenates).
module.exports.baseConfig    = baseConfig;
module.exports.deepMerge     = deepMerge;
module.exports.shouldInjectLSUIElement = shouldInjectLSUIElement;
module.exports.publishConfig = publishConfig;
module.exports.notarizeHooks = notarizeHooks;
module.exports.expandYear    = expandYear;
module.exports.resolveCategory = resolveCategory;
module.exports.CATEGORY_MAP  = CATEGORY_MAP;
module.exports.assertLinuxPackageMetadata = assertLinuxPackageMetadata;
module.exports.assertStoreLogins = assertStoreLogins;
