/**
 * Certificates service tests: the Apple operations against a
 * URL-level recording fake of the App Store Connect client (lib/apple-fixtures.js; the
 * push keys and the listed apps have suites of their own), with the LOCAL
 * pipeline kept real: openssl generates the fixture key/CSR/DER cert, and CSR
 * generation and .p12 export run for real. The keychain import is always a
 * recorder: tests never touch the real macOS keychain. Proves skip semantics, the converged
 * zero-mutation run, CSR reuse (the private key pairs with the issued
 * cert), manual-cert warning flow, bundle-ID/capability/profile
 * reconciliation, and the dry-run zero-write guarantee.
 */
const assert = require('node:assert/strict');
const { describe, test, mkTmp, ownEnv, applyEnv, captureConsole, escapeRegex } = require('@omega.js/devkit/test');
const { execSync } = require('node:child_process');
const fs = require('node:fs');
const { join } = require('node:path');
const jetpack = require('fs-jetpack');

const { SERVICE_ORDER, OPERATIONS, DEFAULTS } = require('../../../src/config.js');
const { PORTAL_CREATE_URL } = require('../../../src/services/certificates/lib/manual-walkthrough.js');
const opener = require('@omega.js/devkit/open');
const { mintCert } = require('@omega.js/devkit/test/mint-cert');
const { unsaid } = require('../../lib/changes.js');
const { openTtyPrompt } = require('../../lib/interactive.js');
const { makeBrandRoot, readConfigSource } = require('../../lib/config-fixture.js');
const { APPLE_CREDENTIAL_NAMES } = require('../../lib/credential-names.js');
const { snapshot } = require('../../lib/tree-snapshot.js');
const {
  APPLE_KEYS, BRAND_ID, BRAND_NAME, BUNDLE_IDENTIFIER, FUTURE,
  stageBrand, appleDirOf, stageP8, stageHome, brandConfig, fakeApple, bundleRecord, runService, ONLY, changesOf,
} = require('../../lib/apple-fixtures.js');

// Tests must never see real credentials from the shell environment
applyEnv(APPLE_CREDENTIAL_NAMES);

const ALL_TYPES = DEFAULTS.certificates.providers.apple.certificates.map((c) => c.type);
const AUTOMATED_TYPES = DEFAULTS.certificates.providers.apple.certificates.filter((c) => !c.manual).map((c) => c.type);

// ─── Real openssl fixture material (one key, self-signed DER cert, CSR) ─────
// The cert derives from FIXTURE_KEY, so `openssl pkcs12 -export` accepts the
// pair — exactly the pairing constraint the CSR-reuse behavior protects.

const FIXTURE_DIR = mkTmp('omega-certs-fixture-');
execSync(
  `openssl req -x509 -nodes -newkey rsa:2048 -keyout "${FIXTURE_DIR}/private.key" -out "${FIXTURE_DIR}/cert.cer" -days 365 -subj "/CN=Fixture/C=US" -outform DER`,
  { stdio: 'pipe' },
);
execSync(
  `openssl req -new -key "${FIXTURE_DIR}/private.key" -out "${FIXTURE_DIR}/request.csr" -subj "/emailAddress=TEAMTEST12@apple.com/CN=Fixture CSR/C=US"`,
  { stdio: 'pipe' },
);
// The same key, certificates with chosen lifetimes: the three validity rungs
// are measured from the FILE, so each rung needs a real one.
execSync(
  `openssl req -x509 -key "${FIXTURE_DIR}/private.key" -out "${FIXTURE_DIR}/soon.cer" -days 10 -subj "/CN=Fixture Soon/C=US" -outform DER`,
  { stdio: 'pipe' },
);
mintCert({ keyPath: join(FIXTURE_DIR, 'private.key'), certPath: join(FIXTURE_DIR, 'expired.cer'), days: -5, subject: '/CN=Fixture Expired/C=US' });

const FIXTURE_KEY = jetpack.read(join(FIXTURE_DIR, 'private.key'));
const FIXTURE_CSR = jetpack.read(join(FIXTURE_DIR, 'request.csr'));
const FIXTURE_CERT_DER = jetpack.read(join(FIXTURE_DIR, 'cert.cer'), 'buffer');
const FIXTURE_CERT_SOON_DER = jetpack.read(join(FIXTURE_DIR, 'soon.cer'), 'buffer');
const FIXTURE_CERT_EXPIRED_DER = jetpack.read(join(FIXTURE_DIR, 'expired.cer'), 'buffer');

/** Play Apple: issue a certificate from the key whose CSR was submitted. */
function issueFrom(keyPath) {
  const out = join(FIXTURE_DIR, `issued-${Math.random().toString(36).slice(2)}.cer`);
  execSync(
    `openssl req -x509 -key "${keyPath}" -out "${out}" -days 365 -subj "/CN=Fixture Issued/C=US" -outform DER`,
    { stdio: 'pipe' },
  );
  return jetpack.read(out, 'buffer');
}

function cleanCSR(csr) {
  return csr
    .replace('-----BEGIN CERTIFICATE REQUEST-----', '')
    .replace('-----END CERTIFICATE REQUEST-----', '')
    .replace(/\n/g, '');
}

// ─── Fixtures ────────────────────────────────────────────────────────────────

function fakeKeychain() {
  const recorder = { calls: [] };
  recorder.fn = (opts) => {
    recorder.calls.push(opts);
    return { imported: 0, skipped: 0, failed: 0 };
  };
  return recorder;
}

function certRecord(type, id = `cert-${type}`) {
  return { id, type: 'certificates', attributes: { certificateType: type, expirationDate: FUTURE } };
}

/** Apple's record of a profile: made for the brand's own identifier and good, unless the case says otherwise. */
function profileRecord(profileType, name, id = `profile-${profileType}`, { bundleId = 'bundle-1', expirationDate = FUTURE, profileState = 'ACTIVE' } = {}) {
  return {
    id,
    type: 'profiles',
    attributes: { name, profileType, expirationDate, profileState, uuid: `uuid-of-${id}` },
    relationships: { bundleId: { data: { type: 'bundleIds', id: bundleId } } },
  };
}

/** Apple's list of profiles, which names the identifier of each one only to a caller that asks for it. */
const profileList = (...records) => (url) => records.map((record) => (new URL(url).searchParams.get('include') === 'bundleId' ? record : { ...record, relationships: { bundleId: {} } }));

/** The file of a profile, the readable part of it. */
const profileFile = ({ attributes }) => `signed<key>UUID</key><string>${attributes.uuid}</string>`;

/** Apple's answer that carries a profile's file. */
const profileDownload = (record) => ({ data: { attributes: { profileContent: Buffer.from(profileFile(record)).toString('base64') } } });

/** Stage a local .cer (+ paired key, + fresh .p12) as a converged brand has. */
function stageLocalCert(root, type, { key = true, p12 = true, cert = FIXTURE_CERT_DER } = {}) {
  const dir = appleDirOf(root);
  jetpack.write(join(dir, 'certificates', `${type}.cer`), cert);
  if (key) {
    jetpack.write(join(dir, 'csr', type, 'private.key'), FIXTURE_KEY);
  }
  if (p12) {
    // Written after the .cer → newer mtime → exportToP12 no-ops (fresh)
    jetpack.write(join(dir, 'certificates', `${type}.p12`), Buffer.from('fixture-p12'));
  }
}

// ─── Manual-cert interactive walkthrough ─────────────────────────────────────
// Real prompts on fake TTY streams, a stubbed browser opener playing Apple
// (issuing a cert against the CSR the SERVICE staged), and a home of the case's
// own: the whole rescue path runs for real except the portal itself.

const MANUAL_ONLY_CONFIG = { apple: { certificates: [{ type: 'DEVELOPER_ID_INSTALLER_G2', manual: true }] } };

function issueCert({ keyPath, cn, outPath }) {
  execSync(
    `openssl req -x509 -key "${keyPath}" -days 365 -subj "/CN=${cn}/C=US" -outform DER -out "${outPath}"`,
    { stdio: 'pipe' },
  );
}

// The bundle-id policy itself is @omega.js/config's now, pinned by
// packages/config/test/brand/bundle-id.test.js: one derivation for the id this
// service registers and the id the desktop build signs under.

const DECLARED_ID = 'com.fixture.oldapp';
const DECLARING = { desktop: { type: 'desktop', app: { appId: DECLARED_ID } } };

// ─── Profiles ────────────────────────────────────────────────────────────────

const CERT_STATE = {
  MAC_APP_DISTRIBUTION: { id: 'cert-mad', certificateType: 'MAC_APP_DISTRIBUTION', expirationDate: FUTURE },
  DEVELOPER_ID_APPLICATION_G2: { id: 'cert-devid', certificateType: 'DEVELOPER_ID_APPLICATION_G2', expirationDate: FUTURE },
};
const BUNDLE_STATE = { identifier: BUNDLE_IDENTIFIER, id: 'bundle-1', platforms: ['MACOS'] };
const STORE_NAME = `${BRAND_NAME} - MAC_APP_DISTRIBUTION (MACOS)`;
const STORE_PROFILE = profileRecord('MAC_APP_STORE', STORE_NAME);

/** Where the App Store profile is kept under a brand or a company's folder. */
const storeFile = (root) => join(appleDirOf(root), 'profiles', BRAND_ID, 'MAC_APP_DISTRIBUTION', 'MACOS.mobileprovision');

describe('certificates', () => {
  // ─── Registry / defaults pins ────────────────────────────────────────────────
  test('certificates: registered after assets with the five apple operations', () => {
    assert.strictEqual(SERVICE_ORDER[SERVICE_ORDER.indexOf('assets') + 1], 'certificates');
    assert.deepStrictEqual(OPERATIONS.certificates.map((o) => o.name), ['api-key', 'certificates', 'bundle-ids', 'push-keys', 'profiles']);
  });

  test('certificates: defaults pin — no company bundle prefix, G2-only manual types', () => {
    assert.strictEqual(DEFAULTS.certificates.enabled, true);
    assert.strictEqual(DEFAULTS.certificates.providers.apple.bundleIdPrefix, null);
    assert.deepStrictEqual(DEFAULTS.certificates.providers.apple.capabilities, ['APPLE_ID_AUTH']);
    assert.deepStrictEqual(DEFAULTS.certificates.providers.apple.profiles, ['IOS_DISTRIBUTION', 'MAC_APP_DISTRIBUTION', 'DEVELOPER_ID_APPLICATION_G2']);
    assert.deepStrictEqual(DEFAULTS.certificates.providers.apple.certificates, [
      { type: 'DEVELOPMENT' },
      { type: 'IOS_DISTRIBUTION' },
      { type: 'MAC_INSTALLER_DISTRIBUTION' },
      { type: 'MAC_APP_DISTRIBUTION' },
      { type: 'DEVELOPER_ID_APPLICATION_G2', manual: true },
      { type: 'DEVELOPER_ID_INSTALLER_G2', manual: true },
    ]);
  });

  // ─── Setup / skip semantics ──────────────────────────────────────────────────
  test('certificates: certificates.enabled = false skips the service', async () => {
    const result = await runService(brandConfig({ certificates: { enabled: false } }), { root: stageBrand() });
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /certificates\.enabled/);
  });

  test('certificates: scalar certificates: false skips the service', async () => {
    const result = await runService(brandConfig({ certificates: false }), { root: stageBrand() });
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /certificates\.enabled/);
  });

  test('certificates: skips without a desktop or mobile target', async () => {
    const result = await runService(brandConfig({ targets: { web: { type: 'web' }, backend: { type: 'backend' } } }), { root: stageBrand() });
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /no desktop or mobile target/);
  });

  test('certificates: skips without Apple credentials in .env', async () => {
    const result = await runService(brandConfig(), { root: stageBrand() });
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /APPLE_API_ISSUER, APPLE_API_KEY_ID, APPLE_TEAM_ID/);
  });

  test('certificates: skips when the .p8 APPLE_API_KEY_ID names is missing, another key\'s file beside it or not', async () => {
    const root = stageBrand();
    jetpack.write(join(appleDirOf(root), 'AuthKey_OTHERKEY.p8'), 'another key');

    const result = await runService(brandConfig(), { root, options: { env: ownEnv(APPLE_KEYS) } });

    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /AuthKey_TESTKEY\.p8/);
  });

  test('certificates: CSC_KEY_PASSWORD is generated and persisted to the brand .env', async () => {
    const root = stageBrand();
    stageP8(root);
    jetpack.write(join(root, '.env'), 'EXISTING_VAR="keep-me"\n');
    const env = ownEnv(APPLE_KEYS);
    const result = await runService(brandConfig(), { root, operations: ONLY('api-key'), options: { env } });

    assert.strictEqual(result.status, 'success');
    const envText = jetpack.read(join(root, '.env'));
    assert.match(envText, /^EXISTING_VAR="keep-me"$/m);
    const [, written] = /^CSC_KEY_PASSWORD="([A-Za-z0-9_-]{20,})"$/m.exec(envText);
    assert.ok(env.CSC_KEY_PASSWORD === written, 'the run\'s env holds the password the .env does');
  });

  // It exports no certificate, so there is nothing for a password to open
  test('certificates: a brand that only lists apps gets no CSC_KEY_PASSWORD', async () => {
    const root = stageBrand();
    stageP8(root);
    const env = ownEnv(APPLE_KEYS);
    const config = brandConfig({ targets: { phone: { type: 'custom' } }, apple: { apps: [{ bundleId: 'com.fixture.phone' }] } });
    const result = await runService(config, { root, operations: ONLY('api-key'), options: { env } });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual([jetpack.exists(join(root, '.env')), 'CSC_KEY_PASSWORD' in env], [false, false]);
  });

  test('certificates: dry run never writes CSC_KEY_PASSWORD to .env', async () => {
    const root = stageBrand();
    stageP8(root);
    const env = ownEnv(APPLE_KEYS);
    const result = await runService(brandConfig(), { root, operations: ONLY('api-key'), options: { dryRun: true, env } });

    assert.strictEqual(result.status, 'success');
    assert.strictEqual(jetpack.exists(join(root, '.env')), false);
    assert.strictEqual(env.CSC_KEY_PASSWORD, undefined);
  });

  // ─── Converged full run ──────────────────────────────────────────────────────
  test('certificates: a fully converged brand is a zero-mutation no-op across all the operations', async () => {
    const root = stageBrand();
    for (const type of ALL_TYPES) {
      stageLocalCert(root, type);
    }
    const dir = appleDirOf(root);
    // Developer ID needs NO profile, so the converged set is the App
    // Store one alone.
    jetpack.write(storeFile(root), profileFile(STORE_PROFILE));

    const client = fakeApple({
      certificates: ALL_TYPES.map((type) => certRecord(type)),
      bundleIds: [bundleRecord()],
      'bundleIds/bundle-1/bundleIdCapabilities': [{ id: 'cap-1', attributes: { capabilityType: 'APPLE_ID_AUTH' } }],
      profiles: profileList(STORE_PROFILE),
    });
    const keychain = fakeKeychain();

    const result = await runService(brandConfig(), { root, client, keychain: keychain.fn });

    // A download would be a call the stand-in has no answer for
    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(client.mutations(), []);

    // Durable state: trimmed cert records + the resolved bundle ID + profiles
    assert.deepStrictEqual(Object.keys(result.state.certificateMap).sort(), [...ALL_TYPES].sort());
    assert.deepStrictEqual(result.state.certificateMap.DEVELOPMENT, {
      id: 'cert-DEVELOPMENT', certificateType: 'DEVELOPMENT', expirationDate: FUTURE,
    });
    assert.deepStrictEqual(result.state.bundleId, { identifier: BUNDLE_IDENTIFIER, id: 'bundle-1', platforms: ['MACOS'] });
    assert.deepStrictEqual(Object.keys(result.state.profiles).sort(), ['mac_app_distribution-macos']);

    // Keychain import ran once, over the config-listed types' files
    assert.strictEqual(keychain.calls.length, 1);
    assert.deepStrictEqual(keychain.calls[0].p12Files, ALL_TYPES.map((type) => join(dir, 'certificates', `${type}.p12`)));
    assert.strictEqual(keychain.calls[0].certificatePassword, 'fixture-pass');
  });

  // ─── Certificate creation (real CSR pipeline) ────────────────────────────────
  test('certificates: a missing cert is created reusing the preserved CSR, and the .p12 exports for real', async () => {
    const root = stageBrand();
    const dir = appleDirOf(root);
    // Preserved CSR from a previous run — its key pairs with the issued cert
    jetpack.write(join(dir, 'csr', 'MAC_APP_DISTRIBUTION', 'private.key'), FIXTURE_KEY);
    jetpack.write(join(dir, 'csr', 'MAC_APP_DISTRIBUTION', 'request.csr'), FIXTURE_CSR);

    const listed = ALL_TYPES.filter((t) => t !== 'MAC_APP_DISTRIBUTION').map((t) => certRecord(t));
    for (const type of ALL_TYPES.filter((t) => t !== 'MAC_APP_DISTRIBUTION')) {
      stageLocalCert(root, type);
    }

    const client = fakeApple({
      certificates: listed,
      'POST certificates': { data: certRecord('MAC_APP_DISTRIBUTION', 'cert-new') },
      'GET certificates/cert-new': { data: { attributes: { certificateContent: FIXTURE_CERT_DER.toString('base64') } } },
    });
    const keychain = fakeKeychain();

    const result = await runService(brandConfig(), { root, client, keychain: keychain.fn, operations: ONLY('certificates') });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(changesOf(result), [['certificates', 'made']]);

    // The POST carried the preserved CSR verbatim (key/cert pairing survives)
    const post = client.mutations()[0];
    assert.strictEqual(post.path, 'certificates');
    assert.strictEqual(post.body.data.attributes.certificateType, 'MAC_APP_DISTRIBUTION');
    assert.strictEqual(post.body.data.attributes.csrContent, cleanCSR(FIXTURE_CSR));
    assert.strictEqual(jetpack.read(join(dir, 'csr', 'MAC_APP_DISTRIBUTION', 'private.key')), FIXTURE_KEY);

    // Real download + real openssl .p12 export (DER SEQUENCE magic on both)
    const cer = jetpack.read(join(dir, 'certificates', 'MAC_APP_DISTRIBUTION.cer'), 'buffer');
    assert.deepStrictEqual(cer, FIXTURE_CERT_DER);
    const p12 = jetpack.read(join(dir, 'certificates', 'MAC_APP_DISTRIBUTION.p12'), 'buffer');
    assert.strictEqual(p12[0], 0x30);
    assert.strictEqual(result.state.certificateMap.MAC_APP_DISTRIBUTION.id, 'cert-new');
  });

  test('certificates: a first-time cert generates a fresh CSR whose content matches the POST', async () => {
    const root = stageBrand();
    const dir = appleDirOf(root);
    for (const type of ALL_TYPES.filter((t) => t !== 'DEVELOPMENT')) {
      stageLocalCert(root, type);
    }

    // Apple issues FROM the submitted CSR, so the issued cert pairs with the key
    // the service just generated: the .p12 export has its pair.
    const client = fakeApple({
      certificates: ALL_TYPES.filter((t) => t !== 'DEVELOPMENT').map((t) => certRecord(t)),
      'POST certificates': { data: certRecord('DEVELOPMENT', 'cert-dev') },
      'GET certificates/cert-dev': () => ({
        data: { attributes: { certificateContent: issueFrom(join(dir, 'csr', 'DEVELOPMENT', 'private.key')).toString('base64') } },
      }),
    });

    const result = await runService(brandConfig(), { root, client, operations: ONLY('certificates') });

    assert.strictEqual(result.status, 'success');
    const csrOnDisk = jetpack.read(join(dir, 'csr', 'DEVELOPMENT', 'request.csr'));
    assert.ok(jetpack.exists(join(dir, 'csr', 'DEVELOPMENT', 'private.key')));
    assert.strictEqual(client.mutations()[0].body.data.attributes.csrContent, cleanCSR(csrOnDisk));
    assert.deepStrictEqual(changesOf(result), [['certificates', 'made']]);
  });

  // ─── The brand's files over its company's ────────────────────────────────────
  // A brand of a company (context.companyRoot) uses each file it holds and the
  // company's for the rest. Every other test in this file passes no companyRoot.
  test('certificates: a brand of a company with no signing files anywhere mints into the company tree', async () => {
    const root = stageBrand();
    const companyRoot = mkTmp('omega-certs-company-');
    const companyDir = appleDirOf(companyRoot);
    const client = fakeApple({
      certificates: [],
      'POST certificates': { data: certRecord('DEVELOPMENT', 'cert-dev') },
      'GET certificates/cert-dev': () => ({
        data: { attributes: { certificateContent: issueFrom(join(companyDir, 'csr', 'DEVELOPMENT', 'private.key')).toString('base64') } },
      }),
    });

    const result = await runService(brandConfig({ apple: { certificates: [{ type: 'DEVELOPMENT' }] } }), { root, client, operations: ONLY('certificates'), companyRoot });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(jetpack.list(join(companyDir, 'csr', 'DEVELOPMENT')).sort(), ['private.key', 'request.csr']);
    assert.deepStrictEqual(jetpack.list(join(companyDir, 'certificates')).sort(), ['DEVELOPMENT.cer', 'DEVELOPMENT.p12']);
    assert.strictEqual(jetpack.exists(appleDirOf(root)), false);
  });

  test('certificates: the brand\'s .cer with a key only the company holds exports beside the .cer, the company tree untouched', async () => {
    const root = stageBrand();
    const companyRoot = mkTmp('omega-certs-company-');
    const type = 'DEVELOPER_ID_APPLICATION_G2';
    stageLocalCert(root, type, { key: false, p12: false });
    stageLocalCert(companyRoot, type, { cert: FIXTURE_CERT_SOON_DER });
    const companyP12 = join(appleDirOf(companyRoot), 'certificates', `${type}.p12`);
    const keychain = fakeKeychain();

    const result = await runService(brandConfig({ apple: { certificates: [{ type, manual: true }] } }), {
      root, client: fakeApple({ certificates: [certRecord(type)] }), keychain: keychain.fn, operations: ONLY('certificates'), companyRoot,
    });

    const brandP12 = join(appleDirOf(root), 'certificates', `${type}.p12`);
    assert.strictEqual(result.status, 'success');
    assert.strictEqual(jetpack.read(brandP12, 'buffer')[0], 0x30);
    assert.strictEqual(jetpack.read(companyP12), 'fixture-p12');
    // Both levels hold this type's .p12 now, and the keychain gets the brand's alone
    assert.deepStrictEqual(keychain.calls.map((call) => call.p12Files), [[brandP12]]);
  });

  test('certificates: a profile the company holds is synced, not downloaded again', async () => {
    const companyRoot = mkTmp('omega-certs-company-');
    jetpack.write(storeFile(companyRoot), profileFile(STORE_PROFILE));

    const client = fakeApple({ profiles: profileList(STORE_PROFILE) });

    const result = await runService(brandConfig(), {
      root: stageBrand(), companyRoot, operations: ONLY('profiles'), client,
      serviceData: { bundleId: BUNDLE_STATE, certificateMap: CERT_STATE },
    });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(client.calls, [{ method: 'GET', path: 'profiles' }], 'the list alone was asked for');
  });

  test('certificates: a new profile of a brand of a company is filed in the company tree under the brand\'s id', async () => {
    const root = stageBrand();
    const companyRoot = mkTmp('omega-certs-company-');
    const client = fakeApple({
      profiles: profileList(STORE_PROFILE),
      'GET profiles/profile-MAC_APP_STORE': profileDownload(STORE_PROFILE),
    });

    const result = await runService(brandConfig(), {
      root, companyRoot, client, operations: ONLY('profiles'), serviceData: { bundleId: BUNDLE_STATE, certificateMap: CERT_STATE },
    });

    assert.strictEqual(result.status, 'success');
    assert.strictEqual(jetpack.read(storeFile(companyRoot)), profileFile(STORE_PROFILE));
    assert.strictEqual(jetpack.exists(appleDirOf(root)), false);
  });

  // The real client, so the run reads the company's App Store key: Apple's address alone stands in
  test('certificates: a company\'s App Store key and the keychain password of its .env reach the import of the certificates', async (t) => {
    const root = stageBrand();
    const companyRoot = mkTmp('omega-certs-company-');
    const type = 'DEVELOPER_ID_APPLICATION_G2';
    stageP8(companyRoot);
    stageLocalCert(companyRoot, type);
    t.mock.method(global, 'fetch', async () => Response.json({ data: [certRecord(type)], links: {} }));
    const keychain = fakeKeychain();

    const result = await runService(brandConfig({ apple: { certificates: [{ type, manual: true }] } }), {
      root, companyRoot, operations: ONLY('certificates'), keychain: keychain.fn,
      options: { env: ownEnv({ ...APPLE_KEYS, CSC_KEY_PASSWORD: 'fixture-pass', APPLE_KEYCHAIN_PASSWORD: 'keychain-pass' }) },
    });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(keychain.calls.map(({ keychainPassword, p12Files }) => ({ keychainPassword, p12Files })), [
      { keychainPassword: 'keychain-pass', p12Files: [join(appleDirOf(companyRoot), 'certificates', `${type}.p12`)] },
    ]);
  });

  test('certificates: a brand with no files of its own signs from the company tree', async () => {
    const root = stageBrand();
    const companyRoot = mkTmp('omega-certs-company-');
    const companyDir = appleDirOf(companyRoot);

    // The company tree already holds the preserved CSR (a sibling brand — or
    // this one, last run — generated it); the issued cert pairs with ITS key
    jetpack.write(join(companyDir, 'csr', 'DEVELOPMENT', 'private.key'), FIXTURE_KEY);
    jetpack.write(join(companyDir, 'csr', 'DEVELOPMENT', 'request.csr'), FIXTURE_CSR);

    const client = fakeApple({
      certificates: [],
      'POST certificates': { data: certRecord('DEVELOPMENT', 'cert-dev') },
      'GET certificates/cert-dev': { data: { attributes: { certificateContent: FIXTURE_CERT_DER.toString('base64') } } },
    });

    const config = brandConfig({ apple: { certificates: [{ type: 'DEVELOPMENT' }] } });
    const result = await runService(config, { root, client, operations: ONLY('certificates'), companyRoot });

    assert.strictEqual(result.status, 'success');
    // The COMPANY tree's CSR was reused (not regenerated) and everything
    // lands beside it; the brand tree is never created
    assert.strictEqual(jetpack.read(join(companyDir, 'csr', 'DEVELOPMENT', 'private.key')), FIXTURE_KEY);
    assert.ok(jetpack.exists(join(companyDir, 'certificates', 'DEVELOPMENT.cer')));
    assert.ok(jetpack.exists(join(companyDir, 'certificates', 'DEVELOPMENT.p12')));
    assert.strictEqual(jetpack.exists(appleDirOf(root)), false);
  });

  test('certificates: interactive p8 rescue files the download into the signing tree and lands CSC in its .env', async (t) => {
    const root = stageBrand();
    const companyRoot = mkTmp('omega-certs-company-');
    const { home, downloads } = stageHome();

    const tty = openTtyPrompt();
    t.mock.method(opener, 'openExternal', async () => {
      // Play the browser download: the fresh .p8 lands in Downloads
      jetpack.write(join(downloads, 'AuthKey_TEST123AB.p8'), 'fixture-p8-key');
      return true;
    });

    try {
      const run = runService(brandConfig(MANUAL_ONLY_CONFIG), {
        root, operations: [], companyRoot, options: { env: ownEnv({ ...APPLE_KEYS, APPLE_API_KEY_ID: 'TEST123AB', HOME: home }) },
      });
      await tty.answer('Press Enter to open the App Store Connect API keys page', '\r');
      const result = await run;

      assert.strictEqual(result.status, 'success');
      // The .p8 MOVED out of Downloads into the COMPANY signing tree
      const filed = join(appleDirOf(companyRoot), 'AuthKey_TEST123AB.p8');
      assert.strictEqual(jetpack.read(filed), 'fixture-p8-key');
      // A browser leaves a download every user of the computer can read. Windows keeps no such mode
      if (process.platform !== 'win32') assert.strictEqual(fs.statSync(filed).mode & 0o777, 0o600);
      assert.strictEqual(jetpack.exists(join(downloads, 'AuthKey_TEST123AB.p8')), false);
      // The shared .p12 password landed in the COMPANY .env (the env chain
      // loads it under every sibling brand's own .env)
      assert.match(jetpack.read(join(companyRoot, '.env')) || '', /CSC_KEY_PASSWORD="/);
      assert.strictEqual(jetpack.exists(join(root, '.env')), false);
    } finally {
      tty.close();
    }
  });

  // ─── Reuse, never mint over a valid cert ──────────────────────────────
  // Apple only issues so many certificates: a valid cert on the account is REUSED
  // with the local key, and a type that cannot produce its .p12 is an ERROR with
  // the fix in it, never a warning that counts as synced.
  test('certificates: no answer from Apple on which certificates there are makes none and writes over no file', async () => {
    const root = stageBrand();
    for (const type of ALL_TYPES) stageLocalCert(root, type);
    const before = snapshot(appleDirOf(root));
    // A create would go through, and its file would replace the one there
    const client = fakeApple({
      certificates: () => { throw new Error('Apple API request failed (GET https://api.appstoreconnect.apple.com/v1/certificates): [INTERNAL_ERROR] An unexpected error occurred.'); },
      'POST certificates': { data: certRecord('DEVELOPMENT', 'cert-new') },
      'GET certificates/cert-new': { data: { attributes: { certificateContent: FIXTURE_CERT_SOON_DER.toString('base64') } } },
    });

    const result = await runService(brandConfig(), { root, client, operations: ONLY('certificates') });

    assert.deepStrictEqual(client.mutations(), []);
    assert.deepStrictEqual(snapshot(appleDirOf(root)), before);
    assert.strictEqual(result.status, 'error');
    assert.match(result.failed[0].reason, /An unexpected error occurred/);
    assert.ok(!result.goOn, 'a read that fails stops the run');
  });

  test('certificates: a valid cert and its key at the company are reused, with no create call', async () => {
    const root = stageBrand();
    const companyRoot = mkTmp('omega-certs-company-');
    const companyDir = appleDirOf(companyRoot);

    // The company tree holds the cert AND the key it was issued from: the brand
    // tree holds nothing at all
    jetpack.write(join(companyDir, 'certificates', 'DEVELOPER_ID_APPLICATION_G2.cer'), FIXTURE_CERT_DER);
    jetpack.write(join(companyDir, 'csr', 'DEVELOPER_ID_APPLICATION_G2', 'private.key'), FIXTURE_KEY);

    const client = fakeApple({ certificates: [certRecord('DEVELOPER_ID_APPLICATION_G2')] });
    const config = brandConfig({ apple: { certificates: [{ type: 'DEVELOPER_ID_APPLICATION_G2', manual: true }] } });

    const result = await runService(config, { root, client, operations: ONLY('certificates'), companyRoot });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(client.mutations(), [], 'a valid cert is never minted over');
    // The .p12 was exported from the COMPANY key, into the COMPANY tree
    const p12 = jetpack.read(join(companyDir, 'certificates', 'DEVELOPER_ID_APPLICATION_G2.p12'), 'buffer');
    assert.strictEqual(p12[0], 0x30);
    assert.strictEqual(jetpack.exists(appleDirOf(root)), false);
  });

  test('certificates: a valid cert with no private key at either level ERRORS, naming both paths and the fix, and never POSTs', async () => {
    // A .cer in the brand tree with no key anywhere must not count as synced: the
    // mac build would ship unsigned.
    const root = stageBrand();
    const companyRoot = mkTmp('omega-certs-company-');
    jetpack.write(join(appleDirOf(companyRoot), 'certificates', 'DEVELOPER_ID_APPLICATION_G2.cer'), FIXTURE_CERT_DER);

    const client = fakeApple({ certificates: [certRecord('DEVELOPER_ID_APPLICATION_G2')] });
    const config = brandConfig({ apple: { certificates: [{ type: 'DEVELOPER_ID_APPLICATION_G2', manual: true }] } });

    const result = await runService(config, { root, client, operations: ONLY('certificates'), companyRoot });

    assert.strictEqual(result.status, 'error');
    assert.deepStrictEqual(client.mutations(), [], 'no create call happens with no key');
    for (const level of [root, companyRoot]) {
      assert.match(result.error, new RegExp(escapeRegex(join(appleDirOf(level), 'csr', 'DEVELOPER_ID_APPLICATION_G2', 'private.key'))));
    }
    assert.match(result.error, /revoke the certificate/);
    assert.strictEqual(jetpack.exists(join(appleDirOf(companyRoot), 'certificates', 'DEVELOPER_ID_APPLICATION_G2.p12')), false);
  });

  test('certificates: the company\'s .cer and the brand\'s key of another request ERROR with openssl\'s refusal, never POST and write no .p12', async () => {
    const root = stageBrand();
    const companyRoot = mkTmp('omega-certs-company-');
    const type = 'DEVELOPER_ID_APPLICATION_G2';
    const stranger = join(mkTmp('omega-certs-stranger-'), 'private.key');
    execSync(`openssl genrsa -out "${stranger}" 2048`, { stdio: 'pipe' });
    stageLocalCert(companyRoot, type, { p12: false });
    jetpack.copy(stranger, join(appleDirOf(root), 'csr', type, 'private.key'));

    const client = fakeApple({ certificates: [certRecord(type)] });
    const result = await runService(brandConfig({ apple: { certificates: [{ type, manual: true }] } }), { root, client, operations: ONLY('certificates'), companyRoot });

    assert.strictEqual(result.status, 'error');
    assert.match(result.error, /DEVELOPER_ID_APPLICATION_G2: \.p12 export failed \(.*matches private key/s);
    assert.deepStrictEqual(client.mutations(), []);
    for (const level of [root, companyRoot]) {
      assert.deepStrictEqual(jetpack.find(appleDirOf(level), { matching: '*.p12*' }), []);
    }
  });

  // ─── The three validity rungs ────────────────────────────────────────
  // One expiry function (@omega.js/devkit/certs) answers for the walk and for the
  // desktop's validate-certs step: fine, under 30 days warns, expired errors.
  test('certificates: a cert expiring within 30 days WARNS, and an expired one ERRORS', async () => {
    const soonRoot = stageBrand();
    stageLocalCert(soonRoot, 'DEVELOPER_ID_APPLICATION_G2', { cert: FIXTURE_CERT_SOON_DER, p12: false });
    const config = brandConfig({ apple: { certificates: [{ type: 'DEVELOPER_ID_APPLICATION_G2', manual: true }] } });

    const soon = await runService(config, {
      root: soonRoot,
      client: fakeApple({ certificates: [certRecord('DEVELOPER_ID_APPLICATION_G2')] }),
      operations: ONLY('certificates'),
    });

    assert.strictEqual(soon.status, 'warned');
    assert.match(soon.warned[0].reason, /expire within 30 days/);
    // It still SIGNS: a cert with days left is delivered, it is only a warning
    assert.ok(jetpack.exists(join(appleDirOf(soonRoot), 'certificates', 'DEVELOPER_ID_APPLICATION_G2.p12')));

    const expiredRoot = stageBrand();
    stageLocalCert(expiredRoot, 'DEVELOPER_ID_APPLICATION_G2', { cert: FIXTURE_CERT_EXPIRED_DER, p12: false });

    const expired = await runService(config, {
      root: expiredRoot,
      client: fakeApple({ certificates: [certRecord('DEVELOPER_ID_APPLICATION_G2')] }),
      operations: ONLY('certificates'),
    });

    assert.strictEqual(expired.status, 'error');
    assert.match(expired.error, /EXPIRED/);
  });

  // ─── Manual certificates ─────────────────────────────────────────────────────
  test('certificates: missing manual certs warn with portal guidance and never POST', async () => {
    const root = stageBrand();
    for (const type of AUTOMATED_TYPES) {
      stageLocalCert(root, type);
    }

    const client = fakeApple({
      certificates: AUTOMATED_TYPES.map((t) => certRecord(t)),
    });

    const result = await runService(brandConfig(), { root, client, operations: ONLY('certificates') });

    assert.strictEqual(result.status, 'warned');
    assert.deepStrictEqual(client.mutations(), []);
    assert.deepStrictEqual(Object.keys(result.state.certificateMap).sort(), [...AUTOMATED_TYPES].sort(), 'the two manual types are missing');
  });

  test('certificates: a valid local manual cert passes openssl validation and syncs', async () => {
    const root = stageBrand();
    for (const type of AUTOMATED_TYPES) {
      stageLocalCert(root, type);
    }
    // Manual G2 certs exist locally only (no API record): the paired key is what
    // makes them signing material, so the .p12 exports for real from it
    stageLocalCert(root, 'DEVELOPER_ID_APPLICATION_G2', { p12: false });
    stageLocalCert(root, 'DEVELOPER_ID_INSTALLER_G2', { p12: false });

    const client = fakeApple({
      certificates: AUTOMATED_TYPES.map((t) => certRecord(t)),
    });

    const result = await runService(brandConfig(), { root, client, operations: ONLY('certificates') });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(client.mutations(), []);
    assert.deepStrictEqual(Object.keys(result.state.certificateMap).sort(), [...ALL_TYPES].sort());
    assert.strictEqual(result.state.certificateMap.DEVELOPER_ID_APPLICATION_G2.id, 'manual');
    assert.match(result.state.certificateMap.DEVELOPER_ID_APPLICATION_G2.expirationDate, /^\d{4}-/);
  });

  test('certificates: walkthrough stages the CSR, opens the portal, and installs the paired download', async (t) => {
    const root = stageBrand();
    const { home, downloads } = stageHome();
    const client = fakeApple({ certificates: [] });
    const keychain = fakeKeychain();
    const certPath = join(appleDirOf(root), 'certificates', 'DEVELOPER_ID_INSTALLER_G2.cer');

    const tty = openTtyPrompt();
    const opened = [];
    t.mock.method(opener, 'openExternal', async (url) => {
      opened.push(url);
      // Play Apple: issue the cert from the CSR key the service just staged
      issueCert({
        keyPath: join(appleDirOf(root), 'csr', 'DEVELOPER_ID_INSTALLER_G2', 'private.key'),
        cn: 'Developer ID Installer: Fixture (TEAMTEST12)',
        outPath: join(downloads, 'developerID_installer.cer'),
      });
      return true;
    });

    try {
      const run = runService(brandConfig(MANUAL_ONLY_CONFIG), {
        root, client, keychain: keychain.fn, operations: ONLY('certificates'), home,
      });
      await tty.answer('Press Enter to open the Apple Developer portal', '\r');
      const result = await run;

      assert.strictEqual(result.status, 'success');
      assert.strictEqual(result.state.certificateMap.DEVELOPER_ID_INSTALLER_G2.id, 'manual');
      assert.deepStrictEqual(opened, [PORTAL_CREATE_URL]);
      // The picker-friendly CSR copy was staged into Downloads
      assert.ok(jetpack.exists(join(downloads, 'omega-DEVELOPER_ID_INSTALLER_G2.certSigningRequest')));
      // Installed + REAL .p12 export from the paired key + keychain import
      assert.ok(jetpack.exists(certPath));
      assert.ok(jetpack.exists(join(appleDirOf(root), 'certificates', 'DEVELOPER_ID_INSTALLER_G2.p12')));
      assert.strictEqual(keychain.calls.length, 1);
      // Portal-only stays portal-only: nothing was ever POSTed to Apple
      assert.deepStrictEqual(client.mutations(), []);
    } finally {
      tty.close();
    }
  });

  test('certificates: walkthrough rejects a download of the wrong type and (s) keeps the warn contract', async (t) => {
    const root = stageBrand();
    const { home, downloads } = stageHome();
    const client = fakeApple({ certificates: [] });
    const certPath = join(appleDirOf(root), 'certificates', 'DEVELOPER_ID_INSTALLER_G2.cer');

    const tty = openTtyPrompt();
    t.mock.method(opener, 'openExternal', async () => {
      // Right CSR, wrong portal choice: the CN says Developer ID APPLICATION
      issueCert({
        keyPath: join(appleDirOf(root), 'csr', 'DEVELOPER_ID_INSTALLER_G2', 'private.key'),
        cn: 'Developer ID Application: Fixture (TEAMTEST12)',
        outPath: join(downloads, 'developerID_application.cer'),
      });
      return true;
    });

    try {
      const run = runService(brandConfig(MANUAL_ONLY_CONFIG), {
        root, client, operations: ONLY('certificates'), home,
      });
      await tty.answer('Press Enter to open the Apple Developer portal', '\r');
      await tty.answer('(s)=skip', 's');
      const result = await run;

      assert.strictEqual(result.status, 'warned');
      assert.ok(!jetpack.exists(certPath));
    } finally {
      tty.close();
    }
  });

  // ─── Bundle IDs ──────────────────────────────────────────────────────────────
  test('certificates: a missing bundle ID is created with the APPLE_ID_AUTH consent settings', async () => {
    const client = fakeApple({
      bundleIds: [],
      'POST bundleIds': { data: bundleRecord('bundle-new') },
      'POST bundleIdCapabilities': { data: { id: 'cap-new' } },
    });

    const result = await runService(brandConfig(), { root: stageBrand(), client, operations: ONLY('bundle-ids') });

    assert.strictEqual(result.status, 'success');
    const [createPost, capPost] = client.mutations();
    assert.strictEqual(createPost.path, 'bundleIds');
    assert.deepStrictEqual(createPost.body.data.attributes, { identifier: BUNDLE_IDENTIFIER, name: BRAND_NAME, platform: 'IOS' });
    assert.strictEqual(capPost.path, 'bundleIdCapabilities');
    assert.strictEqual(capPost.body.data.attributes.capabilityType, 'APPLE_ID_AUTH');
    assert.deepStrictEqual(capPost.body.data.attributes.settings, [
      { key: 'APPLE_ID_AUTH_APP_CONSENT', options: [{ key: 'PRIMARY_APP_CONSENT', enabled: true }] },
    ]);
    assert.strictEqual(capPost.body.data.relationships.bundleId.data.id, 'bundle-new');
    assert.deepStrictEqual(changesOf(result), [['bundle-ids', 'made'], ['bundle-ids', 'made']]);
    assert.deepStrictEqual(result.state.bundleId, { identifier: BUNDLE_IDENTIFIER, id: 'bundle-new', platforms: ['MACOS'] });
  });

  test('certificates: a missing bundleIdPrefix is ASKED for and the pass continues on it', async (t) => {
    const root = makeBrandRoot('{\n  brand: { id: "fixture-brand" },\n  certificates: { providers: { apple: {} } }, // the prefix lands here\n}\n');
    const client = fakeApple({
      bundleIds: [],
      'POST bundleIds': { data: bundleRecord('bundle-new') },
      'POST bundleIdCapabilities': { data: { id: 'cap-new' } },
    });

    const opened = [];
    t.mock.method(opener, 'openExternal', async (url) => { opened.push(url); return true; });
    const tty = openTtyPrompt();
    try {
      const run = runService(brandConfig({ apple: { bundleIdPrefix: null } }), { root, client, operations: ONLY('bundle-ids') });
      await tty.answer('Apple bundle id prefix', 'com.fixture\r');
      const result = await run;

      assert.strictEqual(result.status, 'success');
      // The pass continued on the prefix just entered
      assert.strictEqual(client.mutations()[0].body.data.attributes.identifier, BUNDLE_IDENTIFIER);
      // ...and it landed in config, comments intact, so nothing asks again
      const written = readConfigSource(root);
      assert.match(written, /bundleIdPrefix: "com\.fixture"/);
      assert.match(written, /\/\/ the prefix lands here/);
      assert.deepStrictEqual(opened, ['https://developer.apple.com/account/resources/identifiers/list']);
    } finally {
      tty.close();
    }
  });

  test('certificates: no bundleIdPrefix on a headless run is a warned skip, never an error', async () => {
    const root = makeBrandRoot('{\n  brand: { id: "fixture-brand" },\n}\n');
    const client = fakeApple({ bundleIds: [] });

    const result = await runService(brandConfig({ apple: { bundleIdPrefix: null } }), { root, client, operations: ONLY('bundle-ids') });

    assert.strictEqual(result.status, 'warned');
    assert.deepStrictEqual(client.mutations(), []);
    // Nothing was written for a value nobody was asked for
    assert.doesNotMatch(readConfigSource(root), /bundleIdPrefix/);
  });

  // The app is signed under the id it declares, so that is the one Apple has to know
  test('certificates: the id a desktop app declares is the one registered, with its capabilities, and the one the profiles get', async () => {
    const client = fakeApple({
      bundleIds: [],
      'POST bundleIds': { data: bundleRecord('bundle-new', DECLARED_ID) },
      'POST bundleIdCapabilities': { data: { id: 'cap-new' } },
    });

    const result = await runService(brandConfig({ targets: DECLARING, apple: { capabilities: ['APPLE_ID_AUTH', 'ICLOUD'] } }), { root: stageBrand(), client, operations: ONLY('bundle-ids') });

    assert.strictEqual(result.status, 'success');
    const [created, ...capabilities] = client.mutations();
    assert.deepStrictEqual([created.path, created.body.data.attributes.identifier], ['bundleIds', DECLARED_ID]);
    assert.deepStrictEqual(capabilities.map(({ path, body }) => [path, body.data.attributes.capabilityType, body.data.relationships.bundleId.data.id]), [
      ['bundleIdCapabilities', 'APPLE_ID_AUTH', 'bundle-new'],
      ['bundleIdCapabilities', 'ICLOUD', 'bundle-new'],
    ]);
    assert.deepStrictEqual(result.state.bundleId, { identifier: DECLARED_ID, id: 'bundle-new', platforms: ['MACOS'] });
  });

  test('certificates: a declared id Apple holds with its capabilities is left as it is', async () => {
    const client = fakeApple({
      bundleIds: [bundleRecord('bundle-old', DECLARED_ID)],
      'bundleIds/bundle-old/bundleIdCapabilities': [{ id: 'cap-1', attributes: { capabilityType: 'APPLE_ID_AUTH' } }],
    });

    const result = await runService(brandConfig({ targets: DECLARING }), { root: stageBrand(), client, operations: ONLY('bundle-ids') });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(client.mutations(), []);
    assert.strictEqual(result.state.bundleId.id, 'bundle-old');
  });

  test('certificates: a brand with a declared id is never asked for a prefix: a headless run registers it, warns of nothing and writes nothing to the config', async () => {
    const source = '{\n  brand: { id: "fixture-brand" },\n}\n';
    const root = makeBrandRoot(source);
    const client = fakeApple({
      bundleIds: [],
      'POST bundleIds': { data: bundleRecord('bundle-new', DECLARED_ID) },
      'POST bundleIdCapabilities': { data: { id: 'cap-new' } },
    });

    const result = await runService(brandConfig({ targets: DECLARING, apple: { bundleIdPrefix: null } }), { root, client, operations: ONLY('bundle-ids') });

    assert.strictEqual(result.status, 'success');
    assert.strictEqual(client.mutations()[0].body.data.attributes.identifier, DECLARED_ID);
    assert.strictEqual(readConfigSource(root), source);
  });

  test('certificates: a missing capability on an existing bundle ID is added', async () => {
    const client = fakeApple({
      bundleIds: [bundleRecord()],
      'bundleIds/bundle-1/bundleIdCapabilities': [],
      'POST bundleIdCapabilities': { data: { id: 'cap-new' } },
    });

    const result = await runService(brandConfig(), { root: stageBrand(), client, operations: ONLY('bundle-ids') });

    assert.strictEqual(result.status, 'success');
    assert.strictEqual(client.mutations().length, 1);
    assert.deepStrictEqual(changesOf(result), [['bundle-ids', 'made']]);
  });

  test('certificates: a capability Apple refuses fails the step and is named, on a bundle ID there or just made', async () => {
    const refused = {
      'POST bundleIdCapabilities': () => {
        throw new Error('Apple API request failed (POST https://api.appstoreconnect.apple.com/v1/bundleIdCapabilities): [ENTITY_ERROR.ATTRIBUTE.INVALID] An attribute value is invalid.');
      },
    };
    const accounts = [
      { bundleIds: [bundleRecord()], 'bundleIds/bundle-1/bundleIdCapabilities': [], ...refused },
      { bundleIds: [], 'POST bundleIds': { data: bundleRecord('bundle-new') }, ...refused },
    ];

    for (const account of accounts) {
      const result = await runService(brandConfig(), { root: stageBrand(), client: fakeApple(account), operations: ONLY('bundle-ids') });

      assert.strictEqual(result.status, 'error');
      assert.deepStrictEqual(result.failed.map(({ operation }) => operation), ['bundle-ids']);
      assert.match(result.failed[0].reason, /An attribute value is invalid/);
      const [failure, ...others] = result.changes.filter(({ status }) => status === 'failed');
      assert.deepStrictEqual(others, []);
      assert.match(failure.what, /APPLE_ID_AUTH/);
    }
  });

  test('certificates: mobile + desktop targets derive both platforms', async () => {
    const client = fakeApple({
      bundleIds: [bundleRecord()],
      'bundleIds/bundle-1/bundleIdCapabilities': [{ id: 'cap-1', attributes: { capabilityType: 'APPLE_ID_AUTH' } }],
    });

    const result = await runService(
      brandConfig({ targets: { desktop: { type: 'desktop' }, mobile: { type: 'mobile' } } }),
      { root: stageBrand(), client, operations: ONLY('bundle-ids') },
    );

    assert.deepStrictEqual(result.state.bundleId.platforms, ['IOS', 'MACOS']);
  });

  test('certificates: a missing profile is created against the bundle ID + cert and downloaded; Developer ID asks for none', async () => {
    const root = stageBrand();
    const client = fakeApple({
      profiles: [],
      'POST profiles': (url, options) => {
        const body = JSON.parse(options.body);
        return { data: profileRecord(body.data.attributes.profileType, body.data.attributes.name, `new-${body.data.attributes.profileType}`) };
      },
      'GET profiles/new-MAC_APP_STORE': { data: { attributes: { profileContent: Buffer.from('fixture-profile').toString('base64') } } },
    });

    const result = await runService(brandConfig(), {
      root, client, operations: ONLY('profiles'),
      serviceData: { bundleId: BUNDLE_STATE, certificateMap: CERT_STATE },
    });

    assert.strictEqual(result.status, 'success');
    // Developer ID is DIRECT distribution: signed, notarized, no profile,
    // so the App Store profile is the ONLY one created.
    assert.deepStrictEqual(changesOf(result), [['profiles', 'made']]);

    const [storePost, ...rest] = client.mutations();
    assert.deepStrictEqual(rest, [], 'nothing is requested for DEVELOPER_ID_APPLICATION_G2');
    assert.deepStrictEqual(storePost.body.data.attributes, { name: `${BRAND_NAME} - MAC_APP_DISTRIBUTION (MACOS)`, profileType: 'MAC_APP_STORE' });
    assert.strictEqual(storePost.body.data.relationships.bundleId.data.id, 'bundle-1');
    assert.deepStrictEqual(storePost.body.data.relationships.certificates.data, [{ type: 'certificates', id: 'cert-mad' }]);
    assert.strictEqual(storePost.body.data.relationships.devices, undefined);

    // Distribution profiles never fetch the device list
    assert.strictEqual(client.calls.some((c) => c.path === 'devices'), false);

    const written = jetpack.read(join(appleDirOf(root), 'profiles', BRAND_ID, 'MAC_APP_DISTRIBUTION', 'MACOS.mobileprovision'));
    assert.strictEqual(written, 'fixture-profile');
  });

  // A brand that changes its identifier keeps its name, so its old profile has the new one's name
  test('certificates: a profile of another app id is none: a new one is made for the brand\'s own and takes the place of the file here, and nothing is deleted', async () => {
    const root = stageBrand();
    const old = profileRecord('MAC_APP_STORE', STORE_NAME, 'profile-old', { bundleId: 'bundle-old' });
    const fresh = profileRecord('MAC_APP_STORE', STORE_NAME, 'profile-new');
    jetpack.write(storeFile(root), profileFile(old));
    const client = fakeApple({
      profiles: profileList(old),
      'GET profiles/profile-old/bundleId': { data: bundleRecord('bundle-old', DECLARED_ID) },
      'POST profiles': { data: fresh },
      'GET profiles/profile-new': profileDownload(fresh),
    });

    const result = await runService(brandConfig(), { root, client, operations: ONLY('profiles'), serviceData: { bundleId: BUNDLE_STATE, certificateMap: CERT_STATE } });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(client.mutations().map(({ method, body }) => [method, body.data.relationships.bundleId.data.id]), [['POST', 'bundle-1']]);
    assert.strictEqual(result.state.profiles['mac_app_distribution-macos'].id, 'profile-new');
    assert.strictEqual(jetpack.read(storeFile(root)), profileFile(fresh));
  });

  // Apple turns every profile of an identifier invalid as one of its capabilities changes
  test('certificates: the run that turns Push Notifications on makes the profile that change turned invalid anew, and says why', async (t) => {
    const lines = captureConsole(t);
    const root = stageBrand();
    const old = profileRecord('MAC_APP_STORE', STORE_NAME, 'profile-old');
    const fresh = profileRecord('MAC_APP_STORE', STORE_NAME, 'profile-new');
    jetpack.write(storeFile(root), profileFile(old));
    const client = fakeApple({
      bundleIds: [bundleRecord()],
      'bundleIds/bundle-1/bundleIdCapabilities': [{ id: 'cap-1', attributes: { capabilityType: 'APPLE_ID_AUTH' } }],
      'POST bundleIdCapabilities': () => {
        old.attributes.profileState = 'INVALID';
        return { data: { id: 'cap-new' } };
      },
      profiles: profileList(old),
      'POST profiles': { data: fresh },
      'GET profiles/profile-new': profileDownload(fresh),
    });

    const config = brandConfig({ apple: { push: ['sandbox'], pushFrom: ['desktop'] } });
    const result = await runService(config, { root, client, operations: ONLY('bundle-ids', 'profiles'), serviceData: { certificateMap: CERT_STATE } });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(client.mutations().map(({ method, path }) => [method, path]), [['POST', 'bundleIdCapabilities'], ['POST', 'profiles']]);
    assert.strictEqual(result.state.profiles['mac_app_distribution-macos'].id, 'profile-new');
    assert.strictEqual(jetpack.read(storeFile(root)), profileFile(fresh));
    assert.strictEqual(lines.filter((line) => line.includes('profile-old') && /invalid/.test(line)).length, 1);
  });

  test('certificates: when Apple refuses the name an old profile has, of another app id or expired, the step fails and names the one to delete, which stays', async (t) => {
    const lines = captureConsole(t);
    const olds = [
      { record: profileRecord('MAC_APP_STORE', STORE_NAME, 'profile-old', { bundleId: 'bundle-old' }), says: DECLARED_ID },
      { record: profileRecord('MAC_APP_STORE', STORE_NAME, 'profile-late', { expirationDate: '2020-01-02T00:00:00.000+00:00' }), says: '2020-01-02' },
    ];

    for (const { record, says } of olds) {
      const root = stageBrand();
      jetpack.write(storeFile(root), profileFile(record));
      const client = fakeApple({
        profiles: profileList(record),
        'GET profiles/profile-old/bundleId': { data: bundleRecord('bundle-old', DECLARED_ID) },
        'POST profiles': () => { throw new Error(`Apple API request failed: [ENTITY_ERROR] Multiple profiles found with the name '${STORE_NAME}'`); },
      });
      lines.length = 0;

      const result = await runService(brandConfig(), { root, client, operations: ONLY('profiles'), serviceData: { bundleId: BUNDLE_STATE, certificateMap: CERT_STATE } });

      assert.strictEqual(result.status, 'error');
      assert.deepStrictEqual(changesOf(result), [['profiles', 'failed']]);
      const advice = lines.filter((line) => /delete/i.test(line));
      assert.strictEqual(advice.length, 1);
      for (const word of [STORE_NAME, record.id, says, 'https://developer.apple.com/account/resources/profiles/list']) assert.ok(advice[0].includes(word), `${word} in ${advice[0]}`);
      assert.deepStrictEqual(client.mutations().map(({ method }) => method), ['POST']);
      assert.strictEqual(jetpack.read(storeFile(root)), profileFile(record));
    }
  });

  test('certificates: the file of an earlier profile is replaced by the one Apple holds', async () => {
    const root = stageBrand();
    jetpack.write(storeFile(root), profileFile(profileRecord('MAC_APP_STORE', STORE_NAME, 'profile-old')));
    const client = fakeApple({ profiles: profileList(STORE_PROFILE), 'GET profiles/profile-MAC_APP_STORE': profileDownload(STORE_PROFILE) });

    const result = await runService(brandConfig(), { root, client, operations: ONLY('profiles'), serviceData: { bundleId: BUNDLE_STATE, certificateMap: CERT_STATE } });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(client.mutations(), []);
    assert.strictEqual(jetpack.read(storeFile(root)), profileFile(STORE_PROFILE));
  });

  test('certificates: a cert known only from its local file cannot back a new profile', async () => {
    const client = fakeApple({ profiles: [] });
    const result = await runService(brandConfig(), {
      root: stageBrand(),
      client,
      operations: ONLY('profiles'),
      serviceData: {
        bundleId: BUNDLE_STATE,
        certificateMap: { MAC_APP_DISTRIBUTION: { id: 'manual', certificateType: 'MAC_APP_DISTRIBUTION', expirationDate: FUTURE } },
      },
    });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(client.mutations(), []);
  });

  // ─── Dry run ─────────────────────────────────────────────────────────────────
  test('certificates: dry run on an empty account plans everything and writes nothing', async (t) => {
    const lines = captureConsole(t);
    const root = stageBrand();
    const client = fakeApple({ certificates: [], bundleIds: [] });
    const keychain = fakeKeychain();

    const result = await runService(brandConfig(), { root, client, keychain: keychain.fn, options: { dryRun: true } });

    // Manual certs are still missing in a dry run — the warning is real
    assert.strictEqual(result.status, 'warned');
    assert.deepStrictEqual(client.mutations(), []);
    assert.strictEqual(keychain.calls.length, 0);
    // One planned change per certificate Apple can issue, then the bundle ID and each capability it would get
    const planned = [
      ...AUTOMATED_TYPES.map((type) => ['certificates', type]),
      ['bundle-ids', BUNDLE_IDENTIFIER],
      ...DEFAULTS.certificates.providers.apple.capabilities.map((capability) => ['bundle-ids', capability]),
    ];
    assert.deepStrictEqual(changesOf(result), planned.map(([operation]) => [operation, 'planned']));
    planned.forEach(([, name], index) => assert.ok(result.changes[index].what.includes(name), name));
    assert.deepStrictEqual(unsaid(result, lines), []);
    assert.strictEqual(result.state?.bundleId, undefined, 'no later step is handed a bundle ID Apple does not hold');

    // ZERO files written — not even directories
    assert.strictEqual(jetpack.exists(appleDirOf(root)), false);
  });

  // ─── Apple agreements ladder ────────────────────────────────────────────────
  test('certificates: Apple\'s agreements-expired 403 is a warning that waits, with guidance (live message shape, no code)', async (t) => {
    const lines = captureConsole(t, ['log', 'warn', 'error']);
    // Apple's real message carries only title+detail, with no
    // FORBIDDEN.REQUIRED_AGREEMENTS_MISSING_OR_EXPIRED code to match on.
    const client = fakeApple({
      certificates: [], // list is empty — the failure fires on CREATE, the live shape
      'POST certificates': () => {
        throw new Error('Apple API request failed (POST https://api.appstoreconnect.apple.com/v1/certificates): A required agreement is missing or has expired.: This request requires an in-effect agreement that has not been signed or has expired.');
      },
    });

    const result = await runService(brandConfig(), {
      root: stageBrand(),
      client,
      operations: ONLY('certificates'),
    });

    assert.strictEqual(result.status, 'warned', 'human-gated prerequisite = warn ladder, not service error');
    assert.strictEqual(result.failed, undefined);
    assert.match(result.warned[0].reason, /agreement/i);
    assert.ok(result.changes.some(({ status }) => status === 'waiting'));
    assert.match(lines.join('\n'), /developer\.apple\.com\/account/, 'the page to sign them on is printed');
  });

  test('certificates: the code-carrying agreements variant warns too, and other Apple errors still fail', async () => {
    const coded = fakeApple({
      certificates: [],
      'POST certificates': () => {
        throw new Error('Apple API request failed (POST …/certificates): [FORBIDDEN.REQUIRED_AGREEMENTS_MISSING_OR_EXPIRED] Forbidden: agreements');
      },
    });
    const warned = await runService(brandConfig(), { root: stageBrand(), client: coded, operations: ONLY('certificates') });
    assert.strictEqual(warned.status, 'warned');

    const broken = fakeApple({
      certificates: [],
      'POST certificates': () => {
        throw new Error('Apple API request failed (POST …/certificates): [INTERNAL_SERVER_ERROR] boom');
      },
    });
    const failed = await runService(brandConfig(), { root: stageBrand(), client: broken, operations: ONLY('certificates') });
    assert.strictEqual(failed.status, 'error', 'only the agreements 403 downgrades');
  });
});
