/**
 * platforms: the ONE shipping vocabulary and format table (#867). What each
 * target can ship, what each format needs to ship, and the versionless
 * artifact names desktop packages under (#620, inherited from the retired
 * desktop-artifacts.js).
 */
const { describe, test, expect } = require('@omega.js/devkit/test');

const {
  PLATFORMS, FORMATS, enabledFormats, formatKeys,
  WINDOWS_SIGNING_STRATEGIES, DEFAULT_WINDOWS_SIGNING_STRATEGY, WINDOWS_CLOUD_PROVIDERS, windowsSigningStrategy, windowsCloudProviderKeys, validateConfig,
  desktopProductName, sanitizeProductName, desktopArtifactName, desktopArtifactNames,
} = require('../src/index.js');
const { snapName, formatKeysSet } = require('../src/platforms.js');
const { ENV_SCHEMA } = require('../src/env-schema.js');
const { SHARED_SCHEMA, TARGET_SCHEMAS } = require('../src/schema.js');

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
    expect(PLATFORMS.desktop).toStrictEqual(['mac', 'windows', 'linux']);
    expect(PLATFORMS.extension).toStrictEqual(['chrome', 'firefox', 'edge']);
    // Every platform in the vocabulary carries a format table, and nothing else does
    expect(Object.keys(FORMATS)).toStrictEqual(['desktop', 'extension']);
    for (const target of Object.keys(FORMATS)) {
      expect(Object.keys(FORMATS[target]), target).toStrictEqual(PLATFORMS[target]);
    }
  });

  test('every format says what it IS: a release asset with an extension, or a store', () => {
    expect(Object.keys(FORMATS.desktop.mac)).toStrictEqual(['dmg']);
    expect(Object.keys(FORMATS.desktop.windows)).toStrictEqual(['nsis']);
    expect(Object.keys(FORMATS.desktop.linux)).toStrictEqual(['deb', 'appimage', 'snap']);
    expect(Object.keys(FORMATS.extension.chrome)).toStrictEqual(['zip', 'store']);

    expect(FORMATS.desktop.windows.nsis.kind).toBe('asset');
    expect(FORMATS.desktop.windows.nsis.ext).toBe('exe');
    expect(FORMATS.desktop.linux.appimage.ext).toBe('AppImage');
    // A store publishes; it is never a file on the releases repo
    expect(FORMATS.desktop.linux.snap.kind).toBe('store');
    expect(FORMATS.desktop.linux.snap.ext).toBe(undefined);
    expect(FORMATS.extension.chrome.store.kind).toBe('store');
    expect(FORMATS.extension.chrome.zip.kind).toBe('asset');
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

    expect(missing, 'a format cannot require a key the env schema does not declare').toStrictEqual([]);
  });

  test('every listing id a format needs is a DECLARED config path (#893), never an env key', () => {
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

    expect(missing).toStrictEqual([]);
    expect(FORMATS.extension.chrome.store.listing).toStrictEqual(['listings.chrome.id']);
    expect(FORMATS.extension.edge.store.listing).toStrictEqual(['listings.edge.id']);
    expect(FORMATS.desktop.mac.dmg.listing).toStrictEqual([]);

    // `listing` is what a store needs BEFORE it can accept an upload, so firefox
    // declares none: AMO takes the manifest's gecko id and the first publish
    // writes the id back (#893). An empty list is what keeps the walk from ever
    // asking a human for a value nothing but a publish can produce.
    expect(FORMATS.extension.firefox.store.listing).toStrictEqual([]);
  });

  test('every store says what it is called and where its listing is created (#867)', () => {
    // The walk opens that page Enter-gated and the publish prints it in the
    // manual step it leaves behind, so both read ONE home.
    for (const [target, platforms] of Object.entries(FORMATS)) {
      for (const [platform, formats] of Object.entries(platforms)) {
        for (const [format, spec] of Object.entries(formats)) {
          if (spec.kind !== 'store') continue;

          expect(spec.label, `${target}.${platform}.${format} needs a label`).toBeTruthy();
          expect(spec.console, `${target}.${platform}.${format} needs the page that creates the listing`).toMatch(/^https:\/\//);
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

    expect(missing).toStrictEqual([]);
  });

  test('each store names its own developer keys, and snap names its login', () => {
    expect(FORMATS.extension.chrome.store.requires).toStrictEqual(['CHROME_CLIENT_ID', 'CHROME_CLIENT_SECRET', 'CHROME_REFRESH_TOKEN']);
    expect(FORMATS.extension.firefox.store.requires).toStrictEqual(['FIREFOX_API_KEY', 'FIREFOX_API_SECRET']);
    expect(FORMATS.extension.edge.store.requires).toStrictEqual(['EDGE_CLIENT_ID', 'EDGE_API_KEY']);
    expect(FORMATS.desktop.linux.snap.requires).toStrictEqual(['SNAPCRAFT_STORE_CREDENTIALS']);
    // A zip needs nothing: it is built and attached, never authenticated
    expect(FORMATS.extension.chrome.zip.requires).toStrictEqual([]);
  });

  test('the Windows signing keys come FROM the schema\'s own gates, never a second list', () => {
    const nsis = FORMATS.desktop.windows.nsis.requires;
    expect(nsis.includes('WIN_EV_TOKEN_PATH')).toBeTruthy();
    expect(nsis.includes('AZURE_TENANT_ID')).toBeTruthy();
    // Every one of them is a key the schema gates on exactly one Windows signing choice
    for (const key of nsis) {
      const entry = ENV_SCHEMA.find((candidate) => candidate.name === key);
      expect(gatedOn(entry).length, key).toBe(1);
      expect(entry.requiredWhen({}), `${key}: a brand with no desktop target owes nothing`).toBe(false);
    }
    // Self-hosted is the default strategy, so its pair is owed by a desktop target that writes none
    for (const key of ['WIN_EV_TOKEN_PATH', 'WIN_CSC_KEY_PASSWORD']) {
      expect(ENV_SCHEMA.find((candidate) => candidate.name === key).requiredWhen(DESKTOP), key).toBe(true);
    }
    // SIGNTOOL_PATH is the runner's own path, gated by nothing, so it is never a ship key
    expect(!nsis.includes('SIGNTOOL_PATH')).toBeTruthy();
  });

  test('formatKeys with a config keeps only the keys that config actually owes', () => {
    const selfHosted = signing({ strategy: 'self-hosted' });
    const cloud = signing({ strategy: 'cloud', cloud: { provider: 'azure' } });

    expect(formatKeys('desktop', 'windows', 'nsis', selfHosted).requires).toStrictEqual(['WIN_EV_TOKEN_PATH', 'WIN_CSC_KEY_PASSWORD']);
    expect(formatKeys('desktop', 'windows', 'nsis', cloud).requires).toStrictEqual(['AZURE_TENANT_ID', 'AZURE_CLIENT_ID', 'AZURE_CLIENT_SECRET', 'AZURE_TRUSTED_SIGNING_ENDPOINT']);
    // The default strategy owes the same pair as the written one
    expect(formatKeys('desktop', 'windows', 'nsis', DESKTOP).requires).toStrictEqual(['WIN_EV_TOKEN_PATH', 'WIN_CSC_KEY_PASSWORD']);
    // No config = the whole declared set, and the listing paths ride along
    expect(formatKeys('desktop', 'windows', 'nsis').requires.length).toBe(FORMATS.desktop.windows.nsis.requires.length);
    expect(formatKeys('extension', 'edge', 'store').listing).toStrictEqual(['listings.edge.id']);
    // An unconditional key is never filtered away: the store keys carry no gate
    expect(formatKeys('extension', 'firefox', 'store', {}).requires).toStrictEqual(['FIREFOX_API_KEY', 'FIREFOX_API_SECRET']);
    expect(formatKeys('desktop', 'linux', 'nope')).toStrictEqual({ requires: [], listing: [] });
  });

  test('formatKeys: a desktop target owes the snap login for the default snap, until the snap or linux is turned off', () => {
    expect(formatKeys('desktop', 'linux', 'snap', DESKTOP).requires).toStrictEqual(['SNAPCRAFT_STORE_CREDENTIALS']);
    expect(formatKeys('desktop', 'linux', 'snap', { ...DESKTOP, platforms: { linux: { formats: { snap: false } } } }).requires).toStrictEqual([]);
    expect(formatKeys('desktop', 'linux', 'snap', { ...DESKTOP, platforms: { linux: false } }).requires).toStrictEqual([]);
    expect(formatKeys('desktop', 'windows', 'nsis', { ...DESKTOP, platforms: { windows: false } }).requires).toStrictEqual([]);
    // A brand with no desktop target owes none of it
    expect(formatKeys('desktop', 'linux', 'snap', {}).requires).toStrictEqual([]);
    expect(formatKeys('desktop', 'windows', 'nsis', {}).requires).toStrictEqual([]);
  });

  test('the Windows signing strategies and cloud providers are the ones the env schema gates on', () => {
    // Every declared choice owes credentials, and every signing key hangs off a declared choice
    const gated = new Set(ENV_SCHEMA.flatMap(gatedOn));
    expect([...gated].sort()).toStrictEqual(Object.keys(SIGNING_CONFIGS).sort());
    expect(WINDOWS_SIGNING_STRATEGIES.includes('self-hosted')).toBeTruthy();
    expect(WINDOWS_SIGNING_STRATEGIES.includes('cloud')).toBeTruthy();
  });

  test('a cloud provider\'s keys are exactly the env schema entries gated on it', () => {
    for (const provider of WINDOWS_CLOUD_PROVIDERS) {
      const expected = ENV_SCHEMA
        .filter((entry) => gatedOn(entry).includes(provider))
        .map((entry) => entry.name);
      expect(expected.length > 0, provider).toBeTruthy();
      expect(windowsCloudProviderKeys(provider), provider).toStrictEqual(expected);
    }
    expect(windowsCloudProviderKeys('imaginary')).toStrictEqual([]);
  });

  test('windowsCloudProviderKeys still names DigiCert\'s two keys once the cloud keys ride signsWith', () => {
    expect(windowsCloudProviderKeys('digicert')).toStrictEqual(['DIGICERT_API_KEY', 'DIGICERT_KEYPAIR_ALIAS']);
  });

  test('the Windows signing strategy defaults to self-hosted, and a configured one wins', () => {
    expect(DEFAULT_WINDOWS_SIGNING_STRATEGY).toBe('self-hosted');
    expect(WINDOWS_SIGNING_STRATEGIES.includes(DEFAULT_WINDOWS_SIGNING_STRATEGY)).toBeTruthy();
    expect(windowsSigningStrategy({})).toBe('self-hosted');
    expect(windowsSigningStrategy(undefined)).toBe('self-hosted');
    expect(windowsSigningStrategy({ platforms: { windows: { signing: { strategy: 'cloud' } } } })).toBe('cloud');
  });

  test('the config schema accepts the declared strategy and cloud provider sets, and refuses anything else', () => {
    const brand = { brand: { id: 'acme', name: 'Acme' } };
    const signing = (value) => ({ ...brand, platforms: { windows: { signing: value } } });
    const errors = (value) => validateConfig(signing(value), { target: 'desktop' }).errors;

    for (const strategy of WINDOWS_SIGNING_STRATEGIES) expect(errors({ strategy }), strategy).toStrictEqual([]);
    for (const provider of WINDOWS_CLOUD_PROVIDERS) expect(errors({ strategy: 'cloud', cloud: { provider } }), provider).toStrictEqual([]);

    const unknownStrategy = errors({ strategy: 'banana' });
    expect(unknownStrategy.length).toBe(1);
    expect(unknownStrategy[0]).toMatch(/platforms\.windows\.signing\.strategy "banana"/);
    const unknownProvider = errors({ strategy: 'cloud', cloud: { provider: 'imaginary' } });
    expect(unknownProvider.length).toBe(1);
    expect(unknownProvider[0]).toMatch(/platforms\.windows\.signing\.cloud\.provider "imaginary"/);
    expect(unknownProvider[0].includes(WINDOWS_CLOUD_PROVIDERS.join(', '))).toBeTruthy();
  });

  // ─── the snap ────────────────────────────────────────────────────────────────
  test('the snap is named brand.id, whatever the product is called', () => {
    expect(snapName({ brand: { id: 'acme-app', name: 'Acme Studio' }, app: { productName: 'Acme Studio Pro' } })).toBe('acme-app');
  });

  test('a brand.id holding `.` or `+` fails validation while the snap ships, naming both, and passes with the snap off', () => {
    // The brand's omega.json5: a desktop target, which ships the snap by default
    const brandConfig = (id, desktop = {}) => ({ brand: { id, name: 'Acme' }, targets: { desktop: { type: 'desktop', ...desktop } } });

    for (const id of ['acme.app', 'acme+app']) {
      const shipping = validateConfig(brandConfig(id)).errors;
      expect(shipping.length, id).toBe(1);
      expect(shipping[0], id).toContain('brand.id');
      expect(shipping[0], id).toContain('platforms.linux.formats.snap');

      const off = brandConfig(id, { platforms: { linux: { formats: { snap: false } } } });
      expect(validateConfig(off).errors, `${id} with the snap off`).toStrictEqual([]);
    }
  });

  test('a store other than the snap is checked against its own keys, never the snap login', () => {
    const snapLogin = { SNAPCRAFT_STORE_CREDENTIALS: 'snap-blob' };
    const edgeKeys = { EDGE_CLIENT_ID: 'edge-client', EDGE_API_KEY: 'edge-key' };

    expect(formatKeysSet('extension', 'edge', 'store', snapLogin), 'the snap login sets no other store').toBe(false);
    expect(formatKeysSet('extension', 'edge', 'store', edgeKeys), 'its own keys set it, with no snap login').toBe(true);
    expect(formatKeysSet('desktop', 'linux', 'snap', edgeKeys), 'another store\'s keys never set the snap').toBe(false);
  });

  test('the snap login is set only by a non-empty SNAPCRAFT_STORE_CREDENTIALS', () => {
    const loggedIn = (env) => formatKeysSet('desktop', 'linux', 'snap', env);

    expect(loggedIn({})).toBe(false);
    expect(loggedIn({ SNAPCRAFT_STORE_CREDENTIALS: '' })).toBe(false);
    expect(loggedIn({ SNAPCRAFT_STORE_CREDENTIALS: 'snap-blob' })).toBe(true);
  });

  // ─── the declaration ─────────────────────────────────────────────────────────
  test('no declaration at all ships everything: every platform, every format', () => {
    expect(enabledFormats({}, 'desktop')).toStrictEqual([
      { platform: 'mac', format: 'dmg', options: {} },
      { platform: 'windows', format: 'nsis', options: {} },
      { platform: 'linux', format: 'deb', options: {} },
      { platform: 'linux', format: 'appimage', options: {} },
      { platform: 'linux', format: 'snap', options: {} },
    ]);
    expect(enabledFormats({}, 'extension').length).toBe(6);
  });

  test('presence is the switch: `false` drops a platform or a format, nothing else does', () => {
    const config = {
      platforms: {
        mac: false,
        windows: {},
        linux: { formats: { snap: false } },
      },
    };

    expect(enabledFormats(config, 'desktop')).toStrictEqual([
      { platform: 'windows', format: 'nsis', options: {} },
      { platform: 'linux', format: 'deb', options: {} },
      { platform: 'linux', format: 'appimage', options: {} },
    ]);
  });

  test('a format\'s own settings ride inside it, and declaring one drops nothing', () => {
    const config = { platforms: { mac: false, windows: false, linux: { formats: { snap: { channels: ['beta'] } } } } };

    expect(enabledFormats(config, 'desktop')).toStrictEqual([
      { platform: 'linux', format: 'deb', options: {} },
      { platform: 'linux', format: 'appimage', options: {} },
      { platform: 'linux', format: 'snap', options: { channels: ['beta'] } },
    ]);
    expect(enabledFormats({ platforms: { chrome: { formats: { store: { channel: 'unlisted' } } }, firefox: false, edge: false } }, 'extension')).toStrictEqual([
        { platform: 'chrome', format: 'zip', options: {} },
        { platform: 'chrome', format: 'store', options: { channel: 'unlisted' } },
      ]);
  });

  test('a platform or format nobody declared is not invented, and an unknown target ships nothing', () => {
    expect(enabledFormats({ platforms: { ios: {} } }, 'desktop').map((entry) => entry.platform)).toStrictEqual(['mac', 'windows', 'linux', 'linux', 'linux']);
    expect(enabledFormats({ platforms: { linux: { formats: { msi: {} } } } }, 'desktop')
      .filter((entry) => entry.platform === 'linux').map((entry) => entry.format)).toStrictEqual(['deb', 'appimage', 'snap']);
    expect(enabledFormats({}, 'web')).toStrictEqual([]);
  });

  // ─── the artifact names (#620, inherited) ────────────────────────────────────
  test('an artifact name carries the platform, the FORMAT and no version', () => {
    expect(desktopArtifactName('Acme App', 'mac', 'dmg')).toBe('Acme-App-mac-dmg.dmg');
    expect(desktopArtifactName('Acme App', 'windows', 'nsis')).toBe('Acme-App-windows-nsis.exe');
    expect(desktopArtifactName('Acme App', 'linux', 'deb')).toBe('Acme-App-linux-deb.deb');
    expect(desktopArtifactName('Acme App', 'linux', 'appimage')).toBe('Acme-App-linux-appimage.AppImage');
    // A store format is never a file, so it has no name to spell
    expect(desktopArtifactName('Acme App', 'linux', 'snap')).toBe('');
  });

  test('an explicit ext builds an electron-builder TEMPLATE', () => {
    expect(desktopArtifactName('Acme App', 'mac', 'dmg', '${ext}')).toBe('Acme-App-mac-dmg.${ext}');
  });

  test('the product name is sanitized for a filename, never blank-guessed', () => {
    expect(sanitizeProductName('Deployment Playground')).toBe('Deployment-Playground');
    expect(sanitizeProductName('  Acme  //  App ')).toBe('Acme-App');
    expect(sanitizeProductName('')).toBe('');
    expect(desktopArtifactName('', 'mac', 'dmg'), 'nothing to name it after, no name').toBe('');
    expect(desktopArtifactName('Acme App', 'mac', 'nope'), 'a format nobody publishes has no name').toBe('');
    expect(desktopArtifactNames('')).toStrictEqual({});
  });

  test('the product name is the packager\'s: app.productName, else brand.name', () => {
    expect(desktopProductName({ app: { productName: 'Acme Studio' }, brand: { name: 'Acme' } })).toBe('Acme Studio');
    expect(desktopProductName({ brand: { name: 'Acme' } })).toBe('Acme');
    expect(desktopProductName({})).toBe('');
    expect(desktopProductName(undefined)).toBe('');
  });

  test('the named artifacts are the ASSET formats only, because the site links files', () => {
    const names = desktopArtifactNames('Acme');
    expect(Object.keys(names)).toStrictEqual(['mac', 'windows', 'linux']);
    expect(Object.keys(names.linux), 'the snap is the Snap Store\'s, never a release asset').toStrictEqual(['deb', 'appimage']);
    expect(Object.keys(names.mac)).toStrictEqual(['dmg']);
  });
});
