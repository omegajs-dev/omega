// Build-layer tests for gulp/tasks/build-config.js: verify the object generation
// from @omega.js/desktop defaults + consumer config + override merging.

const path = require('path');
const jetpack = require('fs-jetpack');
const yaml = require('js-yaml');
const sharp = require('sharp');
const assert = require('node:assert/strict');
const { describe, test, steps, mkTmp, ownEnv, applyEnv, stubModule, writeTree } = require('@omega.js/desktop/test');
const { toSiteGlobal } = require('../../../../dist/vendor/config/site-global.js');
const { copyDefaults } = require('../../../../dist/commands/lib/ensure-target.js');
const { inProject, endOf } = require('../../../lib/_in-project.js');
const { packedBy } = require('../../../lib/_packed.js');

const QUIET = { log() {}, warn() {}, error() {} };
const SNAP_LOGIN = { SNAPCRAFT_STORE_CREDENTIALS: 'fake-creds-blob' };
// The whole file runs signed in to the Snap Store; a case without the login hands its own env.
applyEnv(SNAP_LOGIN);
const TASKS = path.join(__dirname, '..', '..', '..', '..', 'dist', 'gulp', 'tasks');

/**
 * Run `fn(module)` on a gulp task of a project as a process on `platform`, then put the
 * host's platform back: the tasks read it and take no seam for it.
 * @param {string} task - The task file's name under gulp/tasks.
 * @param {{ platform: string, cwd: string, env: object }} host - Node's platform word, the project, the environment.
 * @param {function} fn - Handed the task's module, sync or async.
 * @returns {Promise<*>} What `fn` returns.
 */
async function onHost(task, { platform, cwd, env }, fn) {
  const saved = Object.getOwnPropertyDescriptor(process, 'platform');

  Object.defineProperty(process, 'platform', { ...saved, value: platform });
  try {
    return await inProject(cwd, fn, `gulp/tasks/${task}.js`, { env });
  } finally {
    Object.defineProperty(process, 'platform', saved);
  }
}

/**
 * Run one gulp task's own entry in a scratch desktop project on `platform`.
 * Only electron-builder's `build` is replaced: it would package for real.
 * @param {string} task - The task file's name under gulp/tasks.
 * @param {{ platform: string, login: boolean, snap?: object|false }} world - Node's platform word,
 *   whether SNAPCRAFT_STORE_CREDENTIALS is set, and the snap format's declaration.
 * @returns {Promise<{ error: Error|null, built: object[] }>} What the task ended with, and each build it asked for.
 */
async function driveTask(task, { platform, login, snap = {} }) {
  const root = mkTmp('desktop-snap-task-');
  const desktop = { type: 'desktop', platforms: { linux: { formats: { snap } } } };
  jetpack.write(path.join(root, 'config', 'omega.json5'), JSON.stringify({ brand: { id: 'acme-app', name: 'Acme' }, targets: { desktop } }, null, 2));
  jetpack.write(path.join(root, 'dist', 'electron-builder.yml'), 'appId: dev.acme.app\nproductName: Acme\npublish: { provider: github, owner: Acme-Org, repo: acme-app-releases }\n');

  // The same module path the task's own require('electron-builder') answers from
  const resolved = require.resolve('electron-builder', { paths: [TASKS] });
  const built = [];
  const unstub = stubModule(resolved, { ...require(resolved), build: async (options) => { built.push(options); return []; } });

  const env = { ...ownEnv(['SNAPCRAFT_STORE_CREDENTIALS', 'OMEGA_BUILD_OUTPUT']), ...(login ? SNAP_LOGIN : {}) };
  try {
    return { error: await onHost(task, { platform, cwd: root, env }, endOf), built };
  } finally {
    unstub();
  }
}

/**
 * Run the build-config task in a staged desktop target and read the electron-builder.yml it wrote.
 * @param {string} projectRoot - The target's folder.
 * @param {string} home - The omega home of the run.
 * @returns {Promise<object>} The written yml, parsed.
 */
async function builtConfig(projectRoot, home) {
  const env = ownEnv({ OMEGA_BUILD_OUTPUT: undefined, OMEGA_HOME: home });
  const error = await onHost('build-config', { platform: 'darwin', cwd: projectRoot, env }, endOf);
  if (error) throw error;
  return yaml.load(jetpack.read(path.join(projectRoot, 'dist', 'electron-builder.yml')));
}

/**
 * The electron-builder.yml of a brand's desktop target with these keys of its own.
 * @param {object} desktop - The target's keys: `releases`, `protocols`, ...
 * @param {{ addressed?: boolean }} [options] - `addressed: false` leaves out `repo`, so no releases repo has an address.
 * @returns {Promise<object>} The written yml, parsed.
 */
async function buildConfigWith(desktop, { addressed = true } = {}) {
  const root = writeTree({
    'config/omega.json5': JSON.stringify({
      brand: { id: 'acme-app', name: 'Acme', url: 'https://acme.example.com', contact: { email: 'support@acme.example.com' } },
      ...(addressed ? { repo: { provider: 'github', owner: 'Acme-Org' } } : {}),
      targets: { desktop: { type: 'desktop', ...desktop } },
    }),
    'targets/desktop/package.json': '{ "name": "acme-desktop", "version": "1.0.0" }',
  }, 'desktop-target-keys-');
  return builtConfig(path.join(root, 'targets', 'desktop'), path.join(root, 'home'));
}

/**
 * Run the build-config task in a desktop target of a staged brand whose company is a
 * parent brand on this machine, and read the electron-builder.yml it wrote.
 * @param {{ brand: object, parent: object }} world - The brand's and the parent brand's `brand` sections.
 * @returns {Promise<object>} The written yml, parsed.
 */
async function buildConfigUnderParent({ brand, parent }) {
  const root = mkTmp('desktop-parent-company-');
  const parentRoot = path.join(root, 'parent');
  const projectRoot = path.join(root, 'brand', 'targets', 'desktop');
  jetpack.write(path.join(parentRoot, 'config', 'omega.json5'), JSON.stringify({ brand: parent, company: { id: 'self' } }, null, 2));
  jetpack.write(path.join(root, 'brand', 'config', 'omega.json5'), JSON.stringify({ brand, company: { id: parent.id }, targets: { desktop: { type: 'desktop' } } }, null, 2));
  jetpack.write(path.join(root, 'home', 'brands.json'), JSON.stringify({ [parent.id]: { root: parentRoot } }));
  jetpack.write(path.join(projectRoot, 'package.json'), '{ "name": "acme-desktop", "version": "1.0.0" }');
  return builtConfig(projectRoot, path.join(root, 'home'));
}

// electron-builder names the snap after the Linux executable: linux.executableName,
// else executableName, else the app's package name, which extraMetadata.name overrides
const builtSnapName = (out) => String(out.linux.executableName ?? out.executableName ?? out.extraMetadata?.name ?? '').toLowerCase();

describe('build-config: generate electron-builder.yml from omega.json5', () => {
  const step = steps();

  test('task module exports a function plus baseConfig + deepMerge', step(() => {
    const mod = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'gulp', 'tasks', 'build-config.js'));
    assert.strictEqual(typeof mod, 'function');
    assert.strictEqual(typeof mod.baseConfig, 'function');
    assert.strictEqual(typeof mod.deepMerge, 'function');
  }));

  test('shouldInjectLSUIElement: hidden mode OR hidden login launch → true; everything else → false', step(() => {
    const { shouldInjectLSUIElement } = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'gulp', 'tasks', 'build-config.js'));

    // Hidden startup mode: the tray-only app case.
    assert.strictEqual(shouldInjectLSUIElement({ startup: { mode: 'hidden' } }), true);

    // Normal app whose LOGIN launch is hidden: without the plist key the
    // login launch flashes the dock before applyEarly() can hide it.
    assert.strictEqual(shouldInjectLSUIElement({ startup: { mode: 'normal', openAtLogin: { enabled: true, mode: 'hidden' } } }), true);

    // Plain normal apps never get the key.
    assert.strictEqual(shouldInjectLSUIElement({ startup: { mode: 'normal' } }), false);
    assert.strictEqual(shouldInjectLSUIElement({ startup: { mode: 'normal', openAtLogin: { enabled: true, mode: 'normal' } } }), false);
    assert.strictEqual(shouldInjectLSUIElement({}), false);
    assert.strictEqual(shouldInjectLSUIElement(undefined), false);
  }));

  test('baseConfig: applies appId/productName/copyright from consumer config', step(() => {
    const { baseConfig } = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'gulp', 'tasks', 'build-config.js'));
    const out = baseConfig({
      app: { appId: 'com.itwcreativeworks.somiibo', productName: 'Somiibo', copyright: '© Somiibo' },
    });
    assert.strictEqual(out.appId, 'com.itwcreativeworks.somiibo');
    assert.strictEqual(out.productName, 'Somiibo');
    assert.strictEqual(out.copyright, '© Somiibo');
  }));

  test('baseConfig: ships @omega.js/desktop defaults for mac/win/linux targets', step(() => {
    const { baseConfig } = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'gulp', 'tasks', 'build-config.js'));
    const out = baseConfig({});
    // Mac: dmg + zip, universal arch (one binary that runs on both Intel + Apple Silicon).
    assert.notStrictEqual(out.mac.target.find((t) => t.target === 'dmg'), undefined);
    assert.notStrictEqual(out.mac.target.find((t) => t.target === 'zip'), undefined);
    assert.deepStrictEqual(out.mac.target[0].arch, ['universal']);
    // Win: nsis x64 + ia32 (multi-arch single installer).
    assert.strictEqual(out.win.target[0].target, 'nsis');
    assert.deepStrictEqual(out.win.target[0].arch, ['x64', 'ia32']);
    // Linux: deb + AppImage, both x64. No i386.
    const linuxTargets = out.linux.target.map((t) => t.target);
    assert.ok(linuxTargets.includes('deb'), `expected ${JSON.stringify(linuxTargets)} to include ${JSON.stringify('deb')}`);
    assert.ok(linuxTargets.includes('AppImage'), `expected ${JSON.stringify(linuxTargets)} to include ${JSON.stringify('AppImage')}`);
    for (const t of out.linux.target) {
      assert.deepStrictEqual(t.arch, ['x64']);
    }
  }));

  test('baseConfig: files never pack the target\'s scratch and state dirs', step(() => {
    const { baseConfig } = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'gulp', 'tasks', 'build-config.js'));
    const files = baseConfig({}).files;
    // The boot runner stages .omega/test-app with symlinks into the target and the
    // packager followed them (dangling after a folder rename); none of these dirs
    // is app content anyway.
    for (const dir of ['.omega', '.claude', '.temp', '.cache', '.gh-runners', 'test']) {
      assert.ok(files.includes(`!${dir}/**`), `expected ${JSON.stringify(files)} to include ${JSON.stringify(`!${dir}/**`)}`);
    }
    // src/ stays: the runtime reads src/integrations/* from the app root.
    assert.ok(!files.includes('!src/**'), `expected ${JSON.stringify(files)} not to include ${JSON.stringify('!src/**')}`);
  }));

  test('baseConfig: the DMG is signed with the Developer ID identity', step(() => {
    const { baseConfig } = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'gulp', 'tasks', 'build-config.js'));
    const out = baseConfig({ app: { productName: 'Deployment Playground' } });

    // Gatekeeper assesses a downloaded image by its OWN signature
    // (`--context context:primary-signature`), and electron-builder leaves
    // the image unsigned unless told: run 34735658588 notarized and stapled
    // the DMG, then spctl refused it for the missing signature.
    assert.strictEqual(out.dmg.sign, true);
  }));

  test('notarizeHooks: the DMG is proved per artifact, BEFORE its upload', step(() => {
    const { notarizeHooks } = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'gulp', 'tasks', 'build-config.js'));
    const hooks = notarizeHooks();

    // electron-builder awaits `artifactBuildCompleted` before it emits the
    // `artifactCreated` the publisher uploads on; `afterAllArtifactBuild`
    // runs after every upload is queued. Run 34738410986 published a signed
    // and notarized DMG with no staple because the proof ran there.
    assert.ok(hooks.afterSign.includes(path.join('hooks', 'notarize.js')), `expected ${JSON.stringify(hooks.afterSign)} to include ${JSON.stringify(path.join('hooks', 'notarize.js'))}`);
    assert.ok(hooks.artifactBuildCompleted.includes(path.join('hooks', 'notarize-artifacts.js')), `expected ${JSON.stringify(hooks.artifactBuildCompleted)} to include ${JSON.stringify(path.join('hooks', 'notarize-artifacts.js'))}`);
    assert.strictEqual(hooks.afterAllArtifactBuild, undefined);
  }));

  test('baseConfig: artifact names carry NO version, from @omega.js/config\'s ONE rule', step(() => {
    const { baseConfig } = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'gulp', 'tasks', 'build-config.js'));
    const { desktopArtifactNames } = require('../../../../dist/vendor/config/index.js');
    const out = baseConfig({ app: { productName: 'Deployment Playground' } });
    const names = desktopArtifactNames('Deployment Playground');

    // Versionless names make .../releases/latest/download/<asset> a stable URL, and the
    // site derives its buttons from THESE names, so a second spelling is a dead button.
    // The segment is the FORMAT, the word the site's /download/<platform>/<format> link carries.
    assert.strictEqual(out.dmg.artifactName, names.mac.dmg);
    assert.strictEqual(out.nsis.artifactName, names.windows.nsis);
    assert.strictEqual(out.deb.artifactName, names.linux.deb);
    assert.strictEqual(out.appImage.artifactName, names.linux.appimage);
    assert.strictEqual(out.dmg.artifactName, 'Deployment-Playground-mac-dmg.dmg');
    assert.strictEqual(out.nsis.artifactName, 'Deployment-Playground-windows-nsis.exe');

    // The mac FALLBACK is the auto-update zip's, the one mac artifact that
    // is not a declared format: nobody links it, the feed names it.
    assert.strictEqual(out.mac.artifactName, 'Deployment-Playground-mac.${ext}');
    assert.strictEqual(out.mac.artifactName.replace('${ext}', 'zip'), 'Deployment-Playground-mac.zip');

    // Nothing keeps a ${version} token: every name is stable across releases.
    for (const template of [out.mac.artifactName, out.dmg.artifactName, out.nsis.artifactName, out.deb.artifactName, out.appImage.artifactName, out.linux.artifactName]) {
      assert.ok(!template.includes('${version}'), `expected ${JSON.stringify(template)} not to include ${JSON.stringify('${version}')}`);
    }
  }));

  test('baseConfig: an arch the versionless names cannot spell REFUSES the build', step(() => {
    const { baseConfig } = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'gulp', 'tasks', 'build-config.js'));
    const quiet = { log() {}, warn() {}, error() {} };
    const build = { mode: { build: true }, logger: quiet };

    // Two linux archs share ONE deb name and ONE AppImage name, so the
    // second arch's artifact overwrites the first's.
    let onLinux = null;
    try {
      baseConfig({ platforms: { linux: { arch: ['x64', 'arm64'] } } }, build);
    } catch (e) {
      onLinux = e;
    }
    assert.strictEqual(onLinux === null, false);
    assert.ok(onLinux.message.includes('platforms.linux.arch'), `expected ${JSON.stringify(onLinux.message)} to include ${JSON.stringify('platforms.linux.arch')}`);

    // A non-universal mac build would ship under the name `-mac-universal`.
    let onMac = null;
    try {
      baseConfig({ platforms: { mac: { arch: ['arm64'] } } }, build);
    } catch (e) {
      onMac = e;
    }
    assert.strictEqual(onMac === null, false);
    assert.ok(onMac.message.includes('platforms.mac.arch'), `expected ${JSON.stringify(onMac.message)} to include ${JSON.stringify('platforms.mac.arch')}`);

    // A publish run is a build for this purpose.
    let onPublish = null;
    try {
      baseConfig({ platforms: { mac: { arch: ['arm64'] } } }, { mode: { publish: true }, logger: quiet });
    } catch (e) {
      onPublish = e;
    }
    assert.strictEqual(onPublish === null, false);

    // Development warns and keeps going: the collision only lands when a
    // build actually publishes those files.
    const said = [];
    const loud = { log() {}, warn: (m) => said.push(m), error() {} };
    const out = baseConfig({ platforms: { mac: { arch: ['arm64'] } } }, { mode: { build: false, publish: false }, logger: loud });
    assert.deepStrictEqual(out.mac.target[0].arch, ['arm64']);
    assert.ok(said.join('\n').includes('platforms.mac.arch'), `expected ${JSON.stringify(said.join('\n'))} to include ${JSON.stringify('platforms.mac.arch')}`);
  }));

  test('baseConfig: the shippable arch sets pass: universal mac, single-arch linux, multi-arch windows', step(() => {
    const { baseConfig } = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'gulp', 'tasks', 'build-config.js'));
    const quiet = { log() {}, warn() {}, error() {} };
    const build = { mode: { build: true }, logger: quiet };

    // The defaults are what every brand ships: nothing to refuse.
    const defaults = baseConfig({}, build);
    assert.deepStrictEqual(defaults.mac.target[0].arch, ['universal']);
    assert.deepStrictEqual(defaults.linux.target[0].arch, ['x64']);

    // NSIS merges every arch into ONE installer, so windows is genuinely
    // safe: its multi-arch default is never refused.
    assert.deepStrictEqual(baseConfig({ platforms: { windows: { arch: ['x64', 'ia32', 'arm64'] } } }, build).win.target[0].arch, ['x64', 'ia32', 'arm64']);

    // One linux arch names one deb: an arm64-only brand ships fine.
    assert.deepStrictEqual(baseConfig({ platforms: { linux: { arch: ['arm64'] } } }, build).linux.target[0].arch, ['arm64']);
  }));

  test('baseConfig: notarize is false (notarization runs via afterSign hook)', step(() => {
    const { baseConfig } = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'gulp', 'tasks', 'build-config.js'));
    const out = baseConfig({});
    assert.strictEqual(out.mac.notarize, false);
    assert.strictEqual(out.mac.hardenedRuntime, true);
  }));

  test('deepMerge: arrays in override REPLACE (not concat) defaults', step(() => {
    const { deepMerge } = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'gulp', 'tasks', 'build-config.js'));
    const out = deepMerge(
      { mac: { target: [{ target: 'dmg' }, { target: 'zip' }] } },
      { mac: { target: [{ target: 'dmg', arch: ['x64'] }] } },
    );
    assert.strictEqual(out.mac.target.length, 1);
    assert.deepStrictEqual(out.mac.target[0].arch, ['x64']);
  }));

  test('deepMerge: nested objects merge per-key', step(() => {
    const { deepMerge } = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'gulp', 'tasks', 'build-config.js'));
    const out = deepMerge(
      { mac: { hardenedRuntime: true, gatekeeperAssess: false } },
      { mac: { gatekeeperAssess: true } },
    );
    assert.strictEqual(out.mac.hardenedRuntime, true);
    assert.strictEqual(out.mac.gatekeeperAssess, true);
  }));

  test('deepMerge: top-level keys from override added to base', step(() => {
    const { deepMerge } = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'gulp', 'tasks', 'build-config.js'));
    const out = deepMerge(
      { appId: 'a', mac: {} },
      { extraField: 'hello' },
    );
    assert.strictEqual(out.appId, 'a');
    assert.strictEqual(out.extraField, 'hello');
  }));

  test('baseConfig: falls back to safe defaults when consumer config is empty', step(() => {
    const { baseConfig } = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'gulp', 'tasks', 'build-config.js'));
    const out = baseConfig({});
    assert.ok(out.appId);
    assert.ok(out.productName);
    assert.strictEqual(out.directories.output, 'release');
  }));

  test('expandYear: substitutes {YEAR} with current year', step(() => {
    const { expandYear } = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'gulp', 'tasks', 'build-config.js'));
    const year = new Date().getUTCFullYear();
    assert.strictEqual(expandYear('© {YEAR}, Somiibo'), `© ${year}, Somiibo`);
    assert.strictEqual(expandYear('no token here'), 'no token here');
    assert.strictEqual(expandYear(null), null);
  }));

  test('expandYear: the year is the UTC year, wherever the build runs', step((t) => {
    const { expandYear } = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'gulp', 'tasks', 'build-config.js'));
    // TZ belongs to the whole process, so the case sets it and puts it back
    t.after(applyEnv({ TZ: 'Pacific/Kiritimati' }));
    // Already New Year's Day in Kiritimati, still New Year's Eve in UTC
    t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-31T12:00:00Z') });

    assert.strictEqual(expandYear('© {YEAR}, Somiibo'), '© 2026, Somiibo');
  }));

  test('baseConfig: copyright derives from brand.name, never a hardcoded company', step(() => {
    const { baseConfig } = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'gulp', 'tasks', 'build-config.js'));
    const year = new Date().getUTCFullYear();
    assert.strictEqual(baseConfig({ brand: { name: 'Somiibo' } }).copyright, `© ${year}, Somiibo`);
    assert.strictEqual(baseConfig({}).copyright, `© ${year}`);
  }));

  test('the build-config task under a parent company that resolves (company.credit true) and no app.copyright writes "© <year> <brand> by <company>" as copyright and legalTrademarks', step(async () => {
    const year = new Date().getUTCFullYear();
    const written = await buildConfigUnderParent({
      brand: { id: 'acme-app', name: 'Acme', url: 'https://acme.example.com', contact: { email: 'support@acme.example.com' } },
      parent: { id: 'acme-holdings', name: 'Acme Holdings', url: 'https://acme-holdings.example.com' },
    });

    assert.strictEqual(written.copyright, `© ${year} Acme by Acme Holdings`);
    assert.strictEqual(written.win.legalTrademarks, `© ${year} Acme by Acme Holdings`);
  }));

  test('baseConfig: an app.copyright in config is used as written, parent company or not', step(() => {
    const { baseConfig } = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'gulp', 'tasks', 'build-config.js'));
    const brand = { name: 'Acme' };
    const app = { copyright: 'Copyright Acme Labs Ltd' };
    const worlds = {
      'a parent company': { id: 'acme-holdings', name: 'Acme Holdings', url: 'https://acme-holdings.example.com', credit: true },
      'no parent company': { id: null, name: 'Acme', url: 'https://acme.example.com', credit: false },
    };

    for (const [world, company] of Object.entries(worlds)) {
      const out = baseConfig({ brand, company, app });
      assert.strictEqual(out.copyright, 'Copyright Acme Labs Ltd', world);
      assert.strictEqual(out.win.legalTrademarks, 'Copyright Acme Labs Ltd', world);
    }
  }));

  test('baseConfig: company.credit true with no url credits the parent by name', step(() => {
    const { baseConfig } = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'gulp', 'tasks', 'build-config.js'));
    const year = new Date().getUTCFullYear();
    const out = baseConfig({ brand: { name: 'Acme' }, company: { id: 'acme-holdings', name: 'Acme Holdings', url: null, credit: true } });

    assert.strictEqual(out.copyright, `© ${year} Acme by Acme Holdings`);
    assert.strictEqual(out.win.legalTrademarks, `© ${year} Acme by Acme Holdings`);
  }));

  test('baseConfig: company.credit false reads "© <year>, <brand>", whatever company.name holds', step(() => {
    const { baseConfig } = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'gulp', 'tasks', 'build-config.js'));
    const year = new Date().getUTCFullYear();
    const brand = { name: 'Acme', url: 'https://acme.example.com' };
    const worlds = {
      'no company': { id: null, name: 'Acme', url: 'https://acme.example.com', credit: false },
      'the company brand itself': { id: 'self', name: 'Acme', url: 'https://acme.example.com', credit: false },
      'another name, not credited': { id: 'acme-holdings', name: 'Acme Holdings', url: 'https://acme-holdings.example.com', credit: false },
    };

    for (const [world, company] of Object.entries(worlds)) {
      const out = baseConfig({ brand, company });
      assert.strictEqual(out.copyright, `© ${year}, Acme`, world);
      assert.strictEqual(out.win.legalTrademarks, `© ${year}, Acme`, world);
    }
  }));

  test('baseConfig: copyright {YEAR} token expanded when consumer overrides', step(() => {
    const { baseConfig } = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'gulp', 'tasks', 'build-config.js'));
    const year = new Date().getUTCFullYear();
    const out = baseConfig({ app: { copyright: '© {YEAR}, MyCompany' } });
    assert.strictEqual(out.copyright, `© ${year}, MyCompany`);
  }));

  test('baseConfig: app.category maps to per-platform values', step(() => {
    const { baseConfig } = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'gulp', 'tasks', 'build-config.js'));
    const out = baseConfig({ app: { category: 'developer-tools' } });
    assert.strictEqual(out.mac.category, 'public.app-category.developer-tools');
    assert.strictEqual(out.linux.category, 'Development');
  }));

  test('baseConfig: unknown app.category falls back to productivity', step(() => {
    const { baseConfig } = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'gulp', 'tasks', 'build-config.js'));
    const out = baseConfig({ app: { category: 'made-up-thing' } });
    assert.strictEqual(out.mac.category, 'public.app-category.productivity');
    assert.strictEqual(out.linux.category, 'Utility');
  }));

  test('baseConfig: NSIS defaults to oneClick + shortcuts on', step(() => {
    const { baseConfig } = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'gulp', 'tasks', 'build-config.js'));
    const out = baseConfig({});
    assert.strictEqual(out.nsis.oneClick, true);
    assert.strictEqual(out.nsis.createDesktopShortcut, 'always');
    assert.strictEqual(out.nsis.createStartMenuShortcut, true);
    assert.strictEqual(out.nsis.runAfterFinish, true);
    assert.strictEqual(out.nsis.perMachine, false);
  }));

  test('baseConfig: platforms.windows.oneClick: false produces wizard installer', step(() => {
    const { baseConfig } = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'gulp', 'tasks', 'build-config.js'));
    const out = baseConfig({ platforms: { windows: { oneClick: false } } });
    assert.strictEqual(out.nsis.oneClick, false);
    assert.strictEqual(out.nsis.allowToChangeInstallationDirectory, true);
  }));

  test('baseConfig: a config that declares no platforms ships every format, snap included', step(() => {
    // Presence is the switch and every format defaults ON, so a caller that
    // declares nothing gets the framework's whole shipping set. The snap's
    // second gate is its credentials, which is what keeps a brand that has
    // not run the Snap ask yet from failing CI.
    const { baseConfig } = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'gulp', 'tasks', 'build-config.js'));
    const out = baseConfig({});
    assert.deepStrictEqual(out.linux.target.map((t) => t.target), ['deb', 'AppImage', 'snap']);
    assert.notStrictEqual(out.snap, undefined);
  }));

  test('baseConfig: the snap is named brand.id, the same name the Snap Store link ends in', step(() => {
    const { baseConfig } = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'gulp', 'tasks', 'build-config.js'));
    // No name or product name spells the id, so only brand.id can answer it
    const brand = { id: 'acme-app', name: 'Zephyr' };
    const app = { productName: 'Zephyr Studio' };

    const out = baseConfig({ brand, app }, { logger: QUIET });
    const site = toSiteGlobal({ brand, repo: { owner: 'Acme-Org' }, targets: { desktop: { type: 'desktop', app, releases: {} } } });

    assert.strictEqual(builtSnapName(out), 'acme-app');
    assert.strictEqual(site.targets.desktop.downloads.linux.snap.endsWith('/acme-app'), true);
  }));

  test('baseConfig: a Linux build in build mode with the snap on and no snap login goes on', step(async () => {
    // Build mode as the real getMode() reads it, the way `omega build` and the boot runner set it
    const env = ownEnv({ OMEGA_BUILD_MODE: 'true', OMEGA_IS_PUBLISH: undefined, SNAPCRAFT_STORE_CREDENTIALS: undefined });
    const out = await onHost('build-config', { platform: 'linux', cwd: mkTmp('desktop-snap-build-'), env }, ({ baseConfig }) => baseConfig({}, { logger: QUIET }));

    assert.ok(out.linux.target.map((t) => t.target).includes('deb'), `expected ${JSON.stringify(out.linux.target.map((t) => t.target))} to include ${JSON.stringify('deb')}`);
  }));

  test('baseConfig: a Linux build with the snap dropped by `false` builds deb and AppImage', step(() => {
    const { baseConfig } = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'gulp', 'tasks', 'build-config.js'));
    const out = baseConfig({ platforms: { linux: { formats: { snap: false } } } }, { logger: QUIET });

    assert.deepStrictEqual(out.linux.target.map((t) => t.target), ['deb', 'AppImage']);
    assert.strictEqual(out.snap, undefined);
  }));

  test('the package task on Linux refuses the snap with no snap login, naming the format and the key, and packages with it', step(async () => {
    const refused = await driveTask('package', { platform: 'linux', login: false });
    assert.strictEqual(refused.error === null, false, 'no login: refused');
    assert.ok(refused.error.message.includes('platforms.linux.formats.snap'), `expected ${JSON.stringify(refused.error.message)} to include ${JSON.stringify('platforms.linux.formats.snap')}`);
    assert.ok(refused.error.message.includes('SNAPCRAFT_STORE_CREDENTIALS'), `expected ${JSON.stringify(refused.error.message)} to include ${JSON.stringify('SNAPCRAFT_STORE_CREDENTIALS')}`);
    assert.deepStrictEqual(refused.built, [], 'nothing was packaged');

    const packaged = await driveTask('package', { platform: 'linux', login: true });
    assert.strictEqual(packaged.error, null);
    assert.strictEqual(packaged.built.length, 1);
  }));

  test('the package task goes on with no snap login on mac and Windows, and on Linux with the snap dropped by `false`', step(async () => {
    for (const world of [{ platform: 'darwin' }, { platform: 'win32' }, { platform: 'linux', snap: false }]) {
      const { error, built } = await driveTask('package', { ...world, login: false });
      assert.strictEqual(error, null, JSON.stringify(world));
      assert.strictEqual(built.length, 1, JSON.stringify(world));
    }
  }));

  test('the release task on Linux refuses the snap with no snap login, naming the format and the key, and releases with it', step(async () => {
    const refused = await driveTask('release', { platform: 'linux', login: false });
    assert.strictEqual(refused.error === null, false, 'no login: refused');
    assert.ok(refused.error.message.includes('platforms.linux.formats.snap'), `expected ${JSON.stringify(refused.error.message)} to include ${JSON.stringify('platforms.linux.formats.snap')}`);
    assert.ok(refused.error.message.includes('SNAPCRAFT_STORE_CREDENTIALS'), `expected ${JSON.stringify(refused.error.message)} to include ${JSON.stringify('SNAPCRAFT_STORE_CREDENTIALS')}`);
    assert.deepStrictEqual(refused.built, [], 'nothing was released');

    const released = await driveTask('release', { platform: 'linux', login: true });
    assert.strictEqual(released.error, null);
    assert.strictEqual(released.built.length, 1);
  }));

  test('the package-quick task on Linux with the snap on and no snap login does not refuse, and packages with publish: null in place of the yml\'s address', step(async () => {
    const { error, built } = await driveTask('package-quick', { platform: 'linux', login: false });

    assert.strictEqual(error, null);
    assert.strictEqual(built.length, 1);
    assert.strictEqual(built[0].config.publish, null);
  }));

  test('the generated build workflow installs snapcraft on the Linux job', step(async () => {
    const tmp = mkTmp('desktop-snap-workflow-');
    await copyDefaults(tmp);
    const workflow = yaml.load(jetpack.read(path.join(tmp, '.github', 'workflows', 'build.yml')));

    const installs = Object.values(workflow.jobs).flatMap((job) => (job.steps || [])
      .filter((step) => /snap install snapcraft/.test(step.run || '') || /snapcraft/i.test(step.uses || ''))
      .map((step) => ({ job, step })));
    assert.strictEqual(installs.length, 1);
    const { job, step } = installs[0];
    assert.match(`${job.if || ''} ${step.if || ''} ${JSON.stringify(job['runs-on'])}`, /linux|ubuntu/i);
  }));

  test('baseConfig: snap dropped with `false`, no snap target regardless of creds', step(() => {
    const { baseConfig } = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'gulp', 'tasks', 'build-config.js'));
    const out = baseConfig({ platforms: { linux: { formats: { snap: false } } } });
    assert.strictEqual(out.linux.target.find((t) => t.target === 'snap'), undefined);
    assert.strictEqual(out.snap, undefined);
  }));

  test('baseConfig: snap declared + creds present emits snap target + snap publish block', step(() => {
    const { baseConfig } = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'gulp', 'tasks', 'build-config.js'));
    const out = baseConfig({ platforms: { linux: { formats: { snap: { channels: ['edge'] } } } } });
    assert.notStrictEqual(out.linux.target.find((t) => t.target === 'snap'), undefined);
    assert.notStrictEqual(out.snap, undefined);
    assert.strictEqual(out.snap.confinement, 'strict');
    assert.strictEqual(out.snap.publish.provider, 'snapStore');
    assert.deepStrictEqual(out.snap.publish.channels, ['edge'], 'the format\'s own settings ride inside it');
  }));

  test('baseConfig: platforms.<plat>.arch overrides apply per-platform', step(() => {
    const { baseConfig } = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'gulp', 'tasks', 'build-config.js'));
    const out = baseConfig({
      platforms: {
        mac:     { arch: ['arm64'] },
        windows: { arch: ['x64'] },
        linux:   { arch: ['arm64'] },
      },
    });
    assert.deepStrictEqual(out.mac.target[0].arch, ['arm64']);
    assert.deepStrictEqual(out.win.target[0].arch, ['x64']);
    assert.deepStrictEqual(out.linux.target[0].arch, ['arm64']);
  }));

  test('baseConfig: app.languages applied as mac.electronLanguages', step(() => {
    const { baseConfig } = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'gulp', 'tasks', 'build-config.js'));
    const out = baseConfig({ app: { languages: ['en', 'es', 'fr'] } });
    assert.deepStrictEqual(out.mac.electronLanguages, ['en', 'es', 'fr']);
  }));

  test('baseConfig: app.darkModeSupport defaults to true; can be disabled', step(() => {
    const { baseConfig } = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'gulp', 'tasks', 'build-config.js'));
    assert.strictEqual(baseConfig({}).mac.darkModeSupport, true);
    assert.strictEqual(baseConfig({ app: { darkModeSupport: false } }).mac.darkModeSupport, false);
  }));

  test('baseConfig: fileAssociations passthrough when set', step(() => {
    const { baseConfig } = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'gulp', 'tasks', 'build-config.js'));
    const out = baseConfig({ fileAssociations: [{ name: 'Foo', ext: 'foo' }] });
    assert.deepStrictEqual(out.fileAssociations, [{ name: 'Foo', ext: 'foo' }]);
  }));

  test('publishConfig: the auto-update feed is the config\'s releases repo, never the git remote', step(() => {
    const { publishConfig } = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'gulp', 'tasks', 'build-config.js'));

    // A brand nested in another repo (the playground inside this monorepo)
    // resolves to its OWN releases repo: the git remote here is the
    // framework monorepo, and a feed baked from it would 404 forever.
    assert.deepStrictEqual(publishConfig({
      brand: { id: 'omega-playground' },
      repo: { provider: 'github', owner: 'omegajs-dev' },
      releases: {},
    }), {
      provider:    'github',
      owner:       'omegajs-dev',
      repo:        'omega-playground-releases',
      releaseType: 'release',
    });

    // `releases` is a presence switch and nothing more: it takes no owner or
    // repo, so the feed can only ever be the brand's one derived releases repo.
    assert.deepStrictEqual(publishConfig({
      brand: { id: 'acme' },
      repo: { provider: 'github', owner: 'Acme-Org' },
      releases: {},
    }), {
      provider:    'github',
      owner:       'Acme-Org',
      repo:        'acme-releases',
      releaseType: 'release',
    });
  }));

  test('publishConfig: releases off, as `enabled: false` or as `false` alone, and releases on with no repo address, all answer null', step(() => {
    const { publishConfig } = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'gulp', 'tasks', 'build-config.js'));

    for (const releases of [{ enabled: false }, false]) {
      assert.strictEqual(publishConfig({
        brand: { id: 'acme' },
        repo: { provider: 'github', owner: 'Acme-Org' },
        releases,
      }), null, `releases: ${JSON.stringify(releases)}`);
    }

    // No owner anywhere: half an address addresses nothing.
    assert.strictEqual(publishConfig({ brand: { id: 'acme' }, releases: {} }), null);
  }));

  test('baseConfig: no fileAssociations key when the config lists none', step(() => {
    const { baseConfig } = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'gulp', 'tasks', 'build-config.js'));
    assert.strictEqual(baseConfig({}).fileAssociations, undefined);
  }));

  // The .deb target's two metadata facts. electron-builder reads the
  // homepage off the app package.json (`extraMetadata` is what it merges in) and
  // the maintainer off `linux.maintainer`; without them the deb build dies at
  // PACKAGE time, after the AppImage of the same run has already uploaded.
  test('baseConfig: the brand url and support email become the deb metadata', step(() => {
    const { baseConfig } = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'gulp', 'tasks', 'build-config.js'));
    const yaml = require('js-yaml');

    const out = baseConfig({
      brand: {
        name: 'OMEGA Playground',
        url: 'https://playground.omegajs.dev',
        contact: { email: 'support@playground.omegajs.dev' },
      },
    });

    assert.strictEqual(out.extraMetadata.homepage, 'https://playground.omegajs.dev');
    assert.strictEqual(out.linux.maintainer, 'OMEGA Playground <support@playground.omegajs.dev>');

    // And they survive into the file that is actually written.
    const written = yaml.load(yaml.dump(out, { lineWidth: -1, noRefs: true }));
    assert.strictEqual(written.extraMetadata.homepage, 'https://playground.omegajs.dev');
    assert.strictEqual(written.linux.maintainer, 'OMEGA Playground <support@playground.omegajs.dev>');
  }));

  test('assertLinuxPackageMetadata: an absent value names its config key and never writes an empty one', step(async () => {
    const { baseConfig, assertLinuxPackageMetadata } = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'gulp', 'tasks', 'build-config.js'));

    const bare = baseConfig({});
    // Nothing to derive, so nothing is emitted: no `maintainer: ''` in the yml.
    assert.strictEqual('extraMetadata' in bare, false);
    assert.strictEqual('maintainer' in bare.linux, false);

    await assert.rejects(async () => assertLinuxPackageMetadata(bare), { message: /brand\.url/ });
    await assert.rejects(async () => assertLinuxPackageMetadata(bare), { message: /brand\.contact\.email/ });

    // Only the missing half is named.
    const noEmail = baseConfig({ brand: { name: 'App', url: 'https://app.example.com' } });
    await assert.rejects(async () => assertLinuxPackageMetadata(noEmail), { message: /brand\.contact\.email/ });
    assert.strictEqual(noEmail.extraMetadata.homepage, 'https://app.example.com');

    // A consumer override of `linux.maintainer` satisfies it, which is why the
    // assert runs after the electronBuilder merge and not inside baseConfig.
    const overridden = baseConfig({ brand: { name: 'App', url: 'https://app.example.com' } });
    overridden.linux.maintainer = 'App Team <team@app.example.com>';
    assertLinuxPackageMetadata(overridden);

    // And a build with no deb target has nothing to check.
    const noDeb = baseConfig({});
    noDeb.linux.target = [{ target: 'AppImage', arch: ['x64'] }];
    assertLinuxPackageMetadata(noDeb);
  }));

  test('the build-config task in a brand target with no app icon of its own ships the brand brandmark as the app icon', step(async () => {
    const root = mkTmp('desktop-brand-icon-');
    const projectRoot = path.join(root, 'targets', 'desktop');
    const brand = { id: 'acme-app', name: 'Acme', url: 'https://acme.example.com', contact: { email: 'support@acme.example.com' } };
    jetpack.write(path.join(root, 'config', 'omega.json5'), JSON.stringify({ brand, targets: { desktop: { type: 'desktop' } } }, null, 2));
    // Red edge to edge, where the bundled default icon is white at its centre
    jetpack.write(path.join(root, 'assets', 'logo', 'brandmark.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100"><rect width="100" height="100" fill="#ff0000"/></svg>');
    jetpack.write(path.join(projectRoot, 'package.json'), '{ "name": "acme-desktop", "version": "1.0.0" }');

    const env = ownEnv({ OMEGA_BUILD_OUTPUT: undefined, OMEGA_HOME: path.join(root, 'home') });
    const error = await onHost('build-config', { platform: 'darwin', cwd: projectRoot, env }, endOf);

    assert.strictEqual(error, null);
    for (const platform of ['mac', 'windows', 'linux']) {
      const icon = path.join(projectRoot, 'dist', 'config', 'icons', platform, 'icon.png');
      const { width, height } = await sharp(icon).metadata();
      const centre = await sharp(icon).extract({ left: width / 2, top: height / 2, width: 1, height: 1 }).ensureAlpha().raw().toBuffer();
      assert.deepStrictEqual([...centre], [255, 0, 0, 255], `${platform} app icon is the red brandmark`);
    }
  }));
});

describe('build-config: the publish address in electron-builder.yml follows the releases switch', () => {
  // A missing key is what makes electron-builder look for a repo by itself
  for (const releases of [false, { enabled: false }]) {
    test(`releases: ${JSON.stringify(releases)} in a brand's desktop target writes publish: null, never no key`, async () => {
      assert.strictEqual((await buildConfigWith({ releases })).publish, null);
    });
  }

  test('releases on with no repo address writes publish: null too, never no key', async () => {
    assert.strictEqual((await buildConfigWith({ releases: {} }, { addressed: false })).publish, null);
  });

  test('releases on names the brand\'s own releases repo', async () => {
    const { publish } = await buildConfigWith({ releases: {} });

    assert.strictEqual(`${publish.owner}/${publish.repo}`, 'Acme-Org/acme-app-releases');
  });
});

describe('build-config: the link types in electron-builder.yml', () => {
  test('a brand that sets nothing gets one protocols entry, its scheme brand.id under the app\'s name', async () => {
    const { protocols } = await buildConfigWith({});

    assert.deepStrictEqual(protocols, [{ name: 'Acme', schemes: ['acme-app'] }]);
  });

  test('a brand with protocols of its own keeps every one of them, after the brand\'s own type', async () => {
    const own = [{ name: 'Acme Files', schemes: ['acme-files'] }, { name: 'Mail', schemes: ['mailto', 'sms'] }];

    const { protocols } = await buildConfigWith({ protocols: own });

    assert.deepStrictEqual(protocols, [{ name: 'Acme', schemes: ['acme-app'] }, ...own]);
  });
});

describe('build-config: what electron-builder.yml leaves out of the app', () => {
  test('the signing files a runner decodes into config/certs/ and the target\'s config stay out, the app\'s own files go in', async () => {
    const isPacked = packedBy((await buildConfigWith({})).files);

    const inside = ['config/certs/dev-id.p12', 'config/certs/AuthKey.p8', 'config/omega.json5', 'dist/main.bundle.js', 'package.json'].filter(isPacked);

    assert.deepStrictEqual(inside, ['dist/main.bundle.js', 'package.json']);
  });
});
