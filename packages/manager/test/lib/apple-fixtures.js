/**
 * The world of the certificates service's suites: a brand on disk and its config, App Store
 * Connect as a fake client that records each call by its URL, and one run of the service over
 * both. No run reaches Apple or the real macOS keychain, and Downloads is a home's of the case's own.
 */
const { join } = require('node:path');
const { generateKeyPairSync } = require('node:crypto');
const jetpack = require('fs-jetpack');
const { mkTmp, ownEnv } = require('@omega.js/devkit/test');

const { OPERATIONS, DEFAULTS } = require('../../src/config.js');
const { API_BASE } = require('../../src/services/certificates/lib/apple-api.js');
const service = require('../../src/services/certificates/index.js');

const APPLE_KEYS = { APPLE_API_ISSUER: 'issuer-test', APPLE_API_KEY_ID: 'TESTKEY', APPLE_TEAM_ID: 'TEAMTEST12' };

const BRAND_ID = 'fixture-brand';
const BRAND_NAME = 'Fixture Brand';
const PREFIX = 'com.fixture';
// composeBundleId: brand-id dashes become dots (Android-safe segments)
const BUNDLE_IDENTIFIER = 'com.fixture.fixture.brand';
const FUTURE = new Date(Date.now() + 300 * 24 * 3600 * 1000).toISOString();

/** An empty brand folder. */
function stageBrand() {
  return mkTmp('omega-certs-brand-');
}

/** The signing folder of a brand or of a company's folder. */
function appleDirOf(root) {
  return join(root, '.omega', 'certificates', 'apple');
}

/** The App Store Connect key the brand's `.env` names, filed under <root>. */
function stageP8(root) {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  jetpack.write(join(appleDirOf(root), `AuthKey_${APPLE_KEYS.APPLE_API_KEY_ID}.p8`), privateKey.export({ type: 'pkcs8', format: 'pem' }));
}

/** A home of the case's own, and the Downloads folder the walkthroughs read in it. */
function stageHome() {
  const home = mkTmp('omega-certs-home-');
  const downloads = join(home, 'Downloads');
  jetpack.dir(downloads);
  return { home, downloads };
}

/** The brand's resolved config, `apple` its keys at certificates.providers.apple over the defaults. */
function brandConfig({ certificates = {}, apple = {}, targets = { desktop: { type: 'desktop' } } } = {}) {
  return {
    brand: { id: BRAND_ID, name: BRAND_NAME, url: 'https://fixture-brand.test' },
    targets,
    certificates: certificates === false ? false : {
      ...structuredClone(DEFAULTS.certificates),
      ...certificates,
      providers: { apple: { ...structuredClone(DEFAULTS.certificates.providers.apple), bundleIdPrefix: PREFIX, ...apple } },
    },
  };
}

/** What the service holds of the account beside a fake client. */
function fakeSecrets(overrides = {}) {
  return {
    issuerId: 'ISSUER-TEST',
    keyId: 'KEY-TEST',
    teamId: 'TEAMTEST12',
    privateKeyPath: null,
    certificatePassword: 'fixture-pass',
    keychainPassword: null,
    ...overrides,
  };
}

/**
 * URL-level recording fake of the App Store Connect client. paginate
 * responses key by path ('certificates'), request responses by
 * '<METHOD> <path>'. Unconfigured calls throw LOUDLY.
 */
function fakeApple(responses = {}) {
  const client = { calls: [] };

  function resolve(key, ...args) {
    if (!(key in responses)) {
      throw new Error(`fakeApple: unexpected call ${key}`);
    }
    const responder = responses[key];
    return structuredClone(typeof responder === 'function' ? responder(...args) : responder);
  }

  client.paginate = async (url) => {
    const path = url.replace(`${API_BASE}/`, '').split('?')[0];
    client.calls.push({ method: 'GET', path });
    return resolve(path, url);
  };

  client.request = async (url, options = {}) => {
    const method = (options.method || 'GET').toUpperCase();
    const path = url.replace(`${API_BASE}/`, '').split('?')[0];
    const body = options.body ? JSON.parse(options.body) : undefined;
    client.calls.push({ method, path, body });
    return resolve(`${method} ${path}`, url, options);
  };

  client.mutations = () => client.calls.filter((c) => c.method !== 'GET');
  return client;
}

/** Apple's record of an identifier: the brand's own unless the case names another. */
function bundleRecord(id = 'bundle-1', identifier = BUNDLE_IDENTIFIER) {
  return { id, type: 'bundleIds', attributes: { identifier, name: BRAND_NAME, platform: 'IOS' } };
}

/**
 * One run of the service. `home` names the folder whose Downloads it reads, and `pushOrigins` the
 * servers it asks about a push key in place of Apple's.
 */
function runService(config, { root, client, options = {}, keychain, secrets, operations = OPERATIONS.certificates, serviceData = {}, home, companyRoot = null, pushOrigins } = {}) {
  const { id } = config.brand;

  return service.run({
    brandId: id,
    brandRoot: root,
    companyRoot,
    brandConfig: config,
    brand: { id, config, enabledTargets: Object.keys(config.targets || {}), targets: [] },
    targets: [],
    operations,
    // The downloads are read from the home the env names
    options: { env: ownEnv(home ? { HOME: home } : {}), ...options },
    serviceData,
    appleClient: client,
    appleSecrets: client ? (secrets ?? fakeSecrets()) : undefined,
    // Default to a silent fake so no test can ever touch the real keychain
    keychainImport: keychain || (() => ({ imported: 0, skipped: 0, failed: 0 })),
    pushOrigins,
  });
}

/** The service's steps of these names, in its own order. */
const ONLY = (...names) => OPERATIONS.certificates.filter((operation) => names.includes(operation.name));

/** Each change of a run at Apple: its step, and how it ended. */
const changesOf = (result) => result.changes.map(({ operation, status }) => [operation, status]);

module.exports = {
  APPLE_KEYS, BRAND_ID, BRAND_NAME, BUNDLE_IDENTIFIER, FUTURE,
  stageBrand, appleDirOf, stageP8, stageHome, brandConfig, fakeSecrets, fakeApple, bundleRecord, runService, ONLY, changesOf,
};
