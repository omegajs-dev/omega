/**
 * platforms: the ONE shipping vocabulary and format table. What each
 * target can ship, what each format needs to ship, and the versionless
 * artifact names desktop packages under.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');

const {
  PLATFORMS, FORMATS, enabledFormats, formatKeys,
  WINDOWS_SIGNING_STRATEGIES, DEFAULT_WINDOWS_SIGNING_STRATEGY, WINDOWS_CLOUD_PROVIDERS, windowsSigningStrategy, windowsCloudProviderKeys, validateConfig,
  desktopProductName, sanitizeProductName, desktopArtifactName, desktopArtifactNames,
} = require('../../src/index.js');
const { snapName, formatKeysSet } = require('../../src/platforms.js');
const { ENV_SCHEMA } = require('../../src/env-schema.js');
const { SHARED_SCHEMA, TARGET_SCHEMAS } = require('../../src/schema.js');

const DESKTOP = { targets: { desktop: { type: 'desktop' } } };
const signing = (value) => ({ ...DESKTOP, platforms: { windows: { signing: value } } });
const SIGNING_CONFIGS = {
  'self-hosted': signing({ strategy: 'self-hosted' }),
  ...Object.fromEntries(WINDOWS_CLOUD_PROVIDERS.map((provider) => [provider, signing({ strategy: 'cloud', cloud: { provider } })])),
};

/**
 * The signing configs a key's requiredWhen holds on. A key owed on every
 * signing choice (the default snap's login) hangs off none of them.
 * @param {object} entry - An env schema entry.
 * @returns {string[]} The strategy or cloud provider names.
 */
const gatedOn = (entry) => {
  const names = Object.entries(SIGNING_CONFIGS)
    .filter(([, config]) => typeof entry.requiredWhen === 'function' && entry.requiredWhen(config))
    .map(([name]) => name);
  return names.length === Object.keys(SIGNING_CONFIGS).length ? [] : names;
};

describe('platforms', () => {
  // ─── the vocabulary ──────────────────────────────────────────────────────────
  test('the vocabulary is the client\'s, per target: mac, never macos', () => {
    assert.deepStrictEqual(PLATFORMS.desktop, ['mac', 'windows', 'linux']);
    assert.deepStrictEqual(PLATFORMS.extension, ['chrome', 'firefox', 'edge']);
    // Every platform in the vocabulary carries a format table, and nothing else does
    assert.deepStrictEqual(Object.keys(FORMATS), ['desktop', 'extension']);
    for (const target of Object.keys(FORMATS)) {
      assert.deepStrictEqual(Object.keys(FORMATS[target]), PLATFORMS[target], target);
    }
  });

  test('every format says what it IS: a release asset with an extension, or a store', () => {
    assert.deepStrictEqual(Object.keys(FORMATS.desktop.mac), ['dmg']);
    assert.deepStrictEqual(Object.keys(FORMATS.desktop.windows), ['nsis']);
    assert.deepStrictEqual(Object.keys(FORMATS.desktop.linux), ['deb', 'appimage', 'snap']);
    assert.deepStrictEqual(Object.keys(FORMATS.extension.chrome), ['zip', 'store']);

    assert.strictEqual(FORMATS.desktop.windows.nsis.kind, 'asset');
    assert.strictEqual(FORMATS.desktop.windows.nsis.ext, 'exe');
    assert.strictEqual(FORMATS.desktop.linux.appimage.ext, 'AppImage');
    // A store publishes; it is never a file on the releases repo
    assert.strictEqual(FORMATS.desktop.linux.snap.kind, 'store');
    assert.strictEqual(FORMATS.desktop.linux.snap.ext, undefined);
    assert.strictEqual(FORMATS.extension.chrome.store.kind, 'store');
    assert.strictEqual(FORMATS.extension.chrome.zip.kind, 'asset');
  });

  // ─── the keys a format cannot ship without ───────────────────────────────────
  test('every env key a format requires EXISTS in the env schema', () => {
    const names = new Set(ENV_SCHEMA.filter((entry) => entry.name).map((entry) => entry.name));
    const missing = [];

    for (const [target, platforms] of Object.entries(FORMATS)) {
      for (const [platform, formats] of Object.entries(platforms)) {
        for (const [format, spec] of Object.entries(formats)) {
          for (const key of spec.requires) {
            if (!names.has(key)) missing.push(`${target}.${platform}.${format}: ${key}`);
          }
        }
      }
    }

    assert.deepStrictEqual(missing, [], 'a format cannot require a key the env schema does not declare');
  });

  test('every listing value a format needs is a DECLARED config path, never an env key', () => {
    const paths = new Set([...SHARED_SCHEMA, ...Object.values(TARGET_SCHEMAS).flat()].map((rule) => rule.path));
    const missing = [];

    for (const platforms of Object.values(FORMATS)) {
      for (const formats of Object.values(platforms)) {
        for (const spec of Object.values(formats)) {
          for (const path of spec.listing) {
            if (!paths.has(path)) missing.push(path);
          }
        }
      }
    }

    assert.deepStrictEqual(missing, []);
    // Chrome's store API addresses an item under the account that owns it
    assert.deepStrictEqual(FORMATS.extension.chrome.store.listing, ['listings.chrome.id', 'listings.chrome.publisher']);
    assert.deepStrictEqual(FORMATS.extension.edge.store.listing, ['listings.edge.id']);
    assert.deepStrictEqual(FORMATS.desktop.mac.dmg.listing, []);

    // `listing` is what a store needs BEFORE it can accept an upload, so firefox
    // declares none: AMO takes the manifest's gecko id, which the local scaffold
    // pins into config. An empty list keeps the walk from asking a human for it.
    assert.deepStrictEqual(FORMATS.extension.firefox.store.listing, []);
  });

  test('every store says what it is called and where its listing is created', () => {
    // The walk opens that page Enter-gated and the publish prints it in the
    // manual step it leaves behind, so both read ONE home.
    for (const [target, platforms] of Object.entries(FORMATS)) {
      for (const [platform, formats] of Object.entries(platforms)) {
        for (const [format, spec] of Object.entries(formats)) {
          if (spec.kind !== 'store') continue;

          assert.ok(spec.label, `${target}.${platform}.${format} needs a label`);
          assert.match(spec.console, /^https:\/\//, `${target}.${platform}.${format} needs the page that creates the listing`);
        }
      }
    }
  });

  test('every platform and format in the table is DECLARED in the config schema', () => {
    // The table and the schema are two files, so a format added to one and not
    // the other is a config key that validates as undeclared or a declaration
    // nothing ships.
    const paths = new Set([...SHARED_SCHEMA, ...Object.values(TARGET_SCHEMAS).flat()].map((rule) => rule.path));
    const missing = [];

    for (const [target, platforms] of Object.entries(FORMATS)) {
      for (const [platform, formats] of Object.entries(platforms)) {
        if (!paths.has(`platforms.${platform}`)) missing.push(`${target}: platforms.${platform}`);
        for (const format of Object.keys(formats)) {
          if (!paths.has(`platforms.${platform}.formats.${format}`)) missing.push(`${target}: platforms.${platform}.formats.${format}`);
        }
      }
    }

    assert.deepStrictEqual(missing, []);
  });

  test('each store names its own developer keys, and snap names its login', () => {
    assert.deepStrictEqual(FORMATS.extension.chrome.store.requires, ['CHROME_CLIENT_ID', 'CHROME_CLIENT_SECRET', 'CHROME_REFRESH_TOKEN']);
    assert.deepStrictEqual(FORMATS.extension.firefox.store.requires, ['FIREFOX_API_KEY', 'FIREFOX_API_SECRET']);
    assert.deepStrictEqual(FORMATS.extension.edge.store.requires, ['EDGE_CLIENT_ID', 'EDGE_API_KEY']);
    assert.deepStrictEqual(FORMATS.desktop.linux.snap.requires, ['SNAPCRAFT_STORE_CREDENTIALS']);
    // A zip needs nothing: it is built and attached, never authenticated
    assert.deepStrictEqual(FORMATS.extension.chrome.zip.requires, []);
  });

  test('the Windows signing keys come FROM the schema\'s own gates, never a second list', () => {
    const nsis = FORMATS.desktop.windows.nsis.requires;
    assert.ok(nsis.includes('WIN_EV_TOKEN_PATH'));
    assert.ok(nsis.includes('AZURE_TENANT_ID'));
    // Every one of them is a key the schema gates on exactly one Windows signing choice
    for (const key of nsis) {
      const entry = ENV_SCHEMA.find((candidate) => candidate.name === key);
      assert.strictEqual(gatedOn(entry).length, 1, key);
      assert.strictEqual(entry.requiredWhen({}), false, `${key}: a brand with no desktop target owes nothing`);
    }
    // Self-hosted is the default strategy, so its pair is owed by a desktop target that writes none
    for (const key of ['WIN_EV_TOKEN_PATH', 'WIN_CSC_KEY_PASSWORD']) {
      assert.strictEqual(ENV_SCHEMA.find((candidate) => candidate.name === key).requiredWhen(DESKTOP), true, key);
    }
    // SIGNTOOL_PATH is the runner's own path, gated by nothing, so it is never a ship key
    assert.ok(!nsis.includes('SIGNTOOL_PATH'));
  });

  test('formatKeys with a config keeps only the keys that config actually owes', () => {
    const selfHosted = signing({ strategy: 'self-hosted' });
    const cloud = signing({ strategy: 'cloud', cloud: { provider: 'azure' } });

    assert.deepStrictEqual(formatKeys('desktop', 'windows', 'nsis', selfHosted).requires, ['WIN_EV_TOKEN_PATH', 'WIN_CSC_KEY_PASSWORD']);
    assert.deepStrictEqual(formatKeys('desktop', 'windows', 'nsis', cloud).requires, ['AZURE_TENANT_ID', 'AZURE_CLIENT_ID', 'AZURE_CLIENT_SECRET', 'AZURE_TRUSTED_SIGNING_ENDPOINT']);
    // The default strategy owes the same pair as the written one
    assert.deepStrictEqual(formatKeys('desktop', 'windows', 'nsis', DESKTOP).requires, ['WIN_EV_TOKEN_PATH', 'WIN_CSC_KEY_PASSWORD']);
    // No config = the whole declared set, and the listing paths ride along
    assert.strictEqual(formatKeys('desktop', 'windows', 'nsis').requires.length, FORMATS.desktop.windows.nsis.requires.length);
    assert.deepStrictEqual(formatKeys('extension', 'edge', 'store').listing, ['listings.edge.id']);
    // An unconditional key is never filtered away: the store keys carry no gate
    assert.deepStrictEqual(formatKeys('extension', 'firefox', 'store', {}).requires, ['FIREFOX_API_KEY', 'FIREFOX_API_SECRET']);
    assert.deepStrictEqual(formatKeys('desktop', 'linux', 'nope'), { requires: [], listing: [] });
  });

  test('formatKeys: a desktop target owes the snap login for the default snap, until the snap or linux is turned off', () => {
    assert.deepStrictEqual(formatKeys('desktop', 'linux', 'snap', DESKTOP).requires, ['SNAPCRAFT_STORE_CREDENTIALS']);
    assert.deepStrictEqual(formatKeys('desktop', 'linux', 'snap', { ...DESKTOP, platforms: { linux: { formats: { snap: false } } } }).requires, []);
    assert.deepStrictEqual(formatKeys('desktop', 'linux', 'snap', { ...DESKTOP, platforms: { linux: false } }).requires, []);
    assert.deepStrictEqual(formatKeys('desktop', 'windows', 'nsis', { ...DESKTOP, platforms: { windows: false } }).requires, []);
    // A brand with no desktop target owes none of it
    assert.deepStrictEqual(formatKeys('desktop', 'linux', 'snap', {}).requires, []);
    assert.deepStrictEqual(formatKeys('desktop', 'windows', 'nsis', {}).requires, []);
  });

  test('the Windows signing strategies and cloud providers are the ones the env schema gates on', () => {
    // Every declared choice owes credentials, and every signing key hangs off a declared choice
    const gated = new Set(ENV_SCHEMA.flatMap(gatedOn));
    assert.deepStrictEqual([...gated].sort(), Object.keys(SIGNING_CONFIGS).sort());
    assert.ok(WINDOWS_SIGNING_STRATEGIES.includes('self-hosted'));
    assert.ok(WINDOWS_SIGNING_STRATEGIES.includes('cloud'));
  });

  test('a cloud provider\'s keys are exactly the env schema entries gated on it', () => {
    for (const provider of WINDOWS_CLOUD_PROVIDERS) {
      const expected = ENV_SCHEMA
        .filter((entry) => gatedOn(entry).includes(provider))
        .map((entry) => entry.name);
      assert.ok(expected.length > 0, provider);
      assert.deepStrictEqual(windowsCloudProviderKeys(provider), expected, provider);
    }
    assert.deepStrictEqual(windowsCloudProviderKeys('imaginary'), []);
  });

  test('windowsCloudProviderKeys still names DigiCert\'s two keys once the cloud keys ride signsWith', () => {
    assert.deepStrictEqual(windowsCloudProviderKeys('digicert'), ['DIGICERT_API_KEY', 'DIGICERT_KEYPAIR_ALIAS']);
  });

  test('the Windows signing strategy defaults to self-hosted, and a configured one wins', () => {
    assert.strictEqual(DEFAULT_WINDOWS_SIGNING_STRATEGY, 'self-hosted');
    assert.ok(WINDOWS_SIGNING_STRATEGIES.includes(DEFAULT_WINDOWS_SIGNING_STRATEGY));
    assert.strictEqual(windowsSigningStrategy({}), 'self-hosted');
    assert.strictEqual(windowsSigningStrategy(undefined), 'self-hosted');
    assert.strictEqual(windowsSigningStrategy({ platforms: { windows: { signing: { strategy: 'cloud' } } } }), 'cloud');
  });

  test('the config schema accepts the declared strategy and cloud provider sets, and refuses anything else', () => {
    const brand = { brand: { id: 'acme', name: 'Acme' } };
    const signing = (value) => ({ ...brand, platforms: { windows: { signing: value } } });
    const errors = (value) => validateConfig(signing(value), { target: 'desktop' }).errors;

    for (const strategy of WINDOWS_SIGNING_STRATEGIES) assert.deepStrictEqual(errors({ strategy }), [], strategy);
    for (const provider of WINDOWS_CLOUD_PROVIDERS) assert.deepStrictEqual(errors({ strategy: 'cloud', cloud: { provider } }), [], provider);

    const unknownStrategy = errors({ strategy: 'banana' });
    assert.strictEqual(unknownStrategy.length, 1);
    assert.match(unknownStrategy[0], /platforms\.windows\.signing\.strategy "banana"/);
    const unknownProvider = errors({ strategy: 'cloud', cloud: { provider: 'imaginary' } });
    assert.strictEqual(unknownProvider.length, 1);
    assert.match(unknownProvider[0], /platforms\.windows\.signing\.cloud\.provider "imaginary"/);
    assert.ok(unknownProvider[0].includes(WINDOWS_CLOUD_PROVIDERS.join(', ')));
  });

  test('the config schema takes mac entitlements as a map and refuses a string, naming the key', () => {
    const errors = (entitlements) => validateConfig({ brand: { id: 'acme', name: 'Acme' }, platforms: { mac: { entitlements } } }, { target: 'desktop' }).errors;

    assert.deepStrictEqual(errors({ 'com.apple.security.device.camera': true, 'com.apple.security.cs.allow-jit': null }), []);

    const asPath = errors('build/entitlements.mac.plist');
    assert.strictEqual(asPath.length, 1);
    assert.ok(asPath[0].includes('platforms.mac.entitlements'));
  });

  // ─── the snap ────────────────────────────────────────────────────────────────
  test('the snap is named brand.id, whatever the product is called', () => {
    assert.strictEqual(snapName({ brand: { id: 'acme-app', name: 'Acme Studio' }, app: { productName: 'Acme Studio Pro' } }), 'acme-app');
  });

  test('a brand.id holding `.` or `+` fails validation while the snap ships, naming both, and passes with the snap off', () => {
    // The brand's omega.json5: a desktop target, which ships the snap by default
    const brandConfig = (id, desktop = {}) => ({ brand: { id, name: 'Acme' }, targets: { desktop: { type: 'desktop', ...desktop } } });

    for (const id of ['acme.app', 'acme+app']) {
      const shipping = validateConfig(brandConfig(id)).errors;
      assert.strictEqual(shipping.length, 1, id);
      assert.ok(shipping[0].includes('brand.id'), id);
      assert.ok(shipping[0].includes('platforms.linux.formats.snap'), id);

      const off = brandConfig(id, { platforms: { linux: { formats: { snap: false } } } });
      assert.deepStrictEqual(validateConfig(off).errors, [], `${id} with the snap off`);
    }
  });

  test('a store other than the snap is checked against its own keys, never the snap login', () => {
    const snapLogin = { SNAPCRAFT_STORE_CREDENTIALS: 'snap-blob' };
    const edgeKeys = { EDGE_CLIENT_ID: 'edge-client', EDGE_API_KEY: 'edge-key' };

    assert.strictEqual(formatKeysSet('extension', 'edge', 'store', snapLogin), false, 'the snap login sets no other store');
    assert.strictEqual(formatKeysSet('extension', 'edge', 'store', edgeKeys), true, 'its own keys set it, with no snap login');
    assert.strictEqual(formatKeysSet('desktop', 'linux', 'snap', edgeKeys), false, 'another store\'s keys never set the snap');
  });

  test('the snap login is set only by a non-empty SNAPCRAFT_STORE_CREDENTIALS', () => {
    const loggedIn = (env) => formatKeysSet('desktop', 'linux', 'snap', env);

    assert.strictEqual(loggedIn({}), false);
    assert.strictEqual(loggedIn({ SNAPCRAFT_STORE_CREDENTIALS: '' }), false);
    assert.strictEqual(loggedIn({ SNAPCRAFT_STORE_CREDENTIALS: 'snap-blob' }), true);
  });

  // ─── the declaration ─────────────────────────────────────────────────────────
  test('no declaration at all ships everything: every platform, every format', () => {
    assert.deepStrictEqual(enabledFormats({}, 'desktop'), [
      { platform: 'mac', format: 'dmg', options: {} },
      { platform: 'windows', format: 'nsis', options: {} },
      { platform: 'linux', format: 'deb', options: {} },
      { platform: 'linux', format: 'appimage', options: {} },
      { platform: 'linux', format: 'snap', options: {} },
    ]);
    assert.strictEqual(enabledFormats({}, 'extension').length, 6);
  });

  test('presence is the switch: `false` drops a platform or a format, nothing else does', () => {
    const config = {
      platforms: {
        mac: false,
        windows: {},
        linux: { formats: { snap: false } },
      },
    };

    assert.deepStrictEqual(enabledFormats(config, 'desktop'), [
      { platform: 'windows', format: 'nsis', options: {} },
      { platform: 'linux', format: 'deb', options: {} },
      { platform: 'linux', format: 'appimage', options: {} },
    ]);
  });

  test('a format\'s own settings ride inside it, and declaring one drops nothing', () => {
    const config = { platforms: { mac: false, windows: false, linux: { formats: { snap: { channels: ['beta'] } } } } };

    assert.deepStrictEqual(enabledFormats(config, 'desktop'), [
      { platform: 'linux', format: 'deb', options: {} },
      { platform: 'linux', format: 'appimage', options: {} },
      { platform: 'linux', format: 'snap', options: { channels: ['beta'] } },
    ]);
    assert.deepStrictEqual(enabledFormats({ platforms: { chrome: { formats: { store: { channel: 'unlisted' } } }, firefox: false, edge: false } }, 'extension'), [
        { platform: 'chrome', format: 'zip', options: {} },
        { platform: 'chrome', format: 'store', options: { channel: 'unlisted' } },
      ]);
    // A list is no settings block
    assert.deepStrictEqual(enabledFormats({ platforms: { mac: false, windows: false, linux: { formats: { deb: false, appimage: false, snap: ['beta'] } } } }, 'desktop'), [{ platform: 'linux', format: 'snap', options: {} }]);
  });

  test('a platform or format nobody declared is not invented, and an unknown target ships nothing', () => {
    assert.deepStrictEqual(enabledFormats({ platforms: { ios: {} } }, 'desktop').map((entry) => entry.platform), ['mac', 'windows', 'linux', 'linux', 'linux']);
    assert.deepStrictEqual(enabledFormats({ platforms: { linux: { formats: { msi: {} } } } }, 'desktop')
      .filter((entry) => entry.platform === 'linux').map((entry) => entry.format), ['deb', 'appimage', 'snap']);
    assert.deepStrictEqual(enabledFormats({}, 'web'), []);
  });

  // ─── the artifact names (inherited) ────────────────────────────────────
  test('an artifact name carries the platform, the FORMAT and no version', () => {
    assert.strictEqual(desktopArtifactName('Acme App', 'mac', 'dmg'), 'Acme-App-mac-dmg.dmg');
    assert.strictEqual(desktopArtifactName('Acme App', 'windows', 'nsis'), 'Acme-App-windows-nsis.exe');
    assert.strictEqual(desktopArtifactName('Acme App', 'linux', 'deb'), 'Acme-App-linux-deb.deb');
    assert.strictEqual(desktopArtifactName('Acme App', 'linux', 'appimage'), 'Acme-App-linux-appimage.AppImage');
    // A store format is never a file, so it has no name to spell
    assert.strictEqual(desktopArtifactName('Acme App', 'linux', 'snap'), '');
  });

  test('an explicit ext builds an electron-builder TEMPLATE', () => {
    assert.strictEqual(desktopArtifactName('Acme App', 'mac', 'dmg', '${ext}'), 'Acme-App-mac-dmg.${ext}');
  });

  test('the product name is sanitized for a filename, never blank-guessed', () => {
    assert.strictEqual(sanitizeProductName('Deployment Playground'), 'Deployment-Playground');
    assert.strictEqual(sanitizeProductName('  Acme  //  App '), 'Acme-App');
    assert.strictEqual(sanitizeProductName(''), '');
    assert.strictEqual(desktopArtifactName('', 'mac', 'dmg'), '', 'nothing to name it after, no name');
    assert.strictEqual(desktopArtifactName('Acme App', 'mac', 'nope'), '', 'a format nobody publishes has no name');
    assert.deepStrictEqual(desktopArtifactNames(''), {});
  });

  test('the product name is the packager\'s: app.productName, else brand.name', () => {
    assert.strictEqual(desktopProductName({ app: { productName: 'Acme Studio' }, brand: { name: 'Acme' } }), 'Acme Studio');
    assert.strictEqual(desktopProductName({ brand: { name: 'Acme' } }), 'Acme');
    assert.strictEqual(desktopProductName({}), '');
    assert.strictEqual(desktopProductName(undefined), '');
  });

  test('the named artifacts are the ASSET formats only, because the site links files', () => {
    const names = desktopArtifactNames('Acme');
    assert.deepStrictEqual(Object.keys(names), ['mac', 'windows', 'linux']);
    assert.deepStrictEqual(Object.keys(names.linux), ['deb', 'appimage'], 'the snap is the Snap Store\'s, never a release asset');
    assert.deepStrictEqual(Object.keys(names.mac), ['dmg']);
  });
});
