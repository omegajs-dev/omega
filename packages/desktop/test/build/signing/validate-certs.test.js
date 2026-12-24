// Build-layer tests for commands/validate-certs.js: what CSC_LINK is allowed to
// carry, the three validity rungs every surface shares, and the rung an UNSET
// key is: the step READS the env the boot derived, and no `config/certs/` scan
// stops a deploy the build would have signed fine.
// The full validate flow (Keychain query, env vars) is exercised via real `npx omega deploy` prechecks.

const path = require('path');
const fs   = require('fs');
const { execFileSync } = require('child_process');

const validateCerts = require(path.join(__dirname, '..', '..', '..', 'dist', 'commands', 'validate-certs.js'));
const assert = require('node:assert/strict');
const { describe, test, steps, ownEnv, mkTmp, captureConsole, PASTED_SECRETS, shownPieces } = require('@omega.js/desktop/test');

// The mac credentials, named to remove each from a case's own env.
const MAC_KEYS = ['CSC_LINK', 'CSC_KEY_PASSWORD', 'CSC_INSTALLER_LINK', 'APPLE_API_KEY', 'APPLE_API_KEY_ID'];

// A REAL signing certificate: a self-signed cert exported to a .p12 with a
// password, so the expiry read is the same openssl path a build takes.
function stageSigningCert({ days = 365 } = {}) {
  const dir = mkTmp('desktop-p12-');
  const keyPath = path.join(dir, 'private.key');
  const certPath = path.join(dir, 'cert.cer');
  const p12Path = path.join(dir, 'dev-id.p12');
  const password = 'fixture-pass';

  execFileSync('openssl', [
    'req', '-x509', '-nodes', '-newkey', 'rsa:2048', '-keyout', keyPath, '-out', certPath,
    '-days', String(days), '-subj', '/CN=Developer ID Application: Fixture/C=US', '-outform', 'DER',
  ], { stdio: 'pipe' });
  execFileSync('openssl', [
    'pkcs12', '-export', '-legacy', '-inkey', keyPath, '-in', certPath, '-out', p12Path,
    '-passout', 'env:OMEGA_P12_PASSWORD',
  ], { stdio: 'pipe', env: { ...process.env, OMEGA_P12_PASSWORD: password } });

  return { dir, p12Path, password };
}

// Run one call as if this leg were `platform`, then put the real value back.
// The mac rungs are darwin-only, so a case about them has to say which
// leg it is rather than inherit the machine the suite happens to run on.
function withPlatform(platform, run) {
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: platform, configurable: true });

  const restore = () => Object.defineProperty(process, 'platform', descriptor);

  let result;
  try {
    result = run();
  } catch (error) {
    restore();
    throw error;
  }

  if (result && typeof result.then === 'function') {
    return result.finally(restore);
  }

  restore();
  return result;
}

describe('validate-certs: the shapes CSC_LINK takes, the three validity rungs, and the unset-key rung', () => {
  const step = steps();

  // The cloud provider is read where sign-windows and the build read it,
  // `platforms.windows.signing.cloud.provider`, so a configured provider is
  // never "not set" and its env vars are checked.
  test('the Windows cloud provider is read from platforms.windows, and its env vars are checked', step(() => {
    const config = { platforms: { windows: { signing: { strategy: 'cloud', cloud: { provider: 'azure' } } } } };
    const azure = { AZURE_TENANT_ID: 't', AZURE_CLIENT_ID: 'c', AZURE_CLIENT_SECRET: 's', AZURE_TRUSTED_SIGNING_ENDPOINT: 'e' };

    const configured = [];
    validateCerts.checkWindows(configured, 'cloud', config, { env: ownEnv(azure) });
    assert.deepStrictEqual(configured, []);

    const bare = [];
    validateCerts.checkWindows(bare, 'cloud', config, { env: ownEnv(Object.keys(azure)) });
    assert.strictEqual(bare.length, 1);
    assert.ok(bare[0].message.includes('Missing cloud-signing env vars for azure'), `expected ${JSON.stringify(bare[0].message)} to include ${JSON.stringify('Missing cloud-signing env vars for azure')}`);
  }));

  // The per-provider keys are the env schema's `requiredWhen` sets, evaluated
  // against a desktop brand that ships the installer and no snap, so a key
  // added to or dropped from a provider there is one validate-certs checks
  // without a second list to edit.
  test('each cloud provider requires exactly the env schema\'s keys for it, and an unknown provider is refused', step(() => {
    const { ENV_SCHEMA } = require('../../../dist/vendor/config/env-schema.js');
    const { WINDOWS_CLOUD_PROVIDERS: providers } = require('../../../dist/vendor/config/index.js');
    assert.ok(providers.length > (0));

    for (const provider of providers) {
      const config = {
        targets: { desktop: { type: 'desktop' } },
        platforms: { linux: { formats: { snap: false } }, windows: { signing: { strategy: 'cloud', cloud: { provider } } } },
      };
      const keys = ENV_SCHEMA.filter((entry) => typeof entry.requiredWhen === 'function' && entry.requiredWhen(config)).map((entry) => entry.name);
      assert.ok(keys.length > (0));

      const bare = [];
      validateCerts.checkWindows(bare, 'cloud', config, { env: ownEnv(keys) });
      assert.deepStrictEqual(bare.map((issue) => issue.message), [`Missing cloud-signing env vars for ${provider}: ${keys.join(', ')}`]);

      const configured = [];
      validateCerts.checkWindows(configured, 'cloud', config, { env: ownEnv(Object.fromEntries(keys.map((key) => [key, 'set']))) });
      assert.deepStrictEqual(configured, []);
    }

    const unknown = [];
    validateCerts.checkWindows(unknown, 'cloud', { platforms: { windows: { signing: { strategy: 'cloud', cloud: { provider: 'imaginary' } } } } });
    assert.strictEqual(unknown.length, 1);
    assert.strictEqual(unknown[0].severity, 'error');
    const supported = `Supported: ${providers.join(', ')}`;
    assert.ok(unknown[0].message.includes(supported), `expected ${JSON.stringify(unknown[0].message)} to include ${JSON.stringify(supported)}`);
  }));

  // BOTH mac credentials take three shapes: a path, an https URL, or the file
  // itself as inline base64, which nearly always holds a `/`. The build workflow
  // ships two of them (only the mac job decodes the base64 secrets to files), and
  // base64 read as a path throws ENAMETOOLONG out of the precheck.
  test('CSC_LINK carrying an inline base64 cert with a / in it is reported, not statted', step(() => {
    const tmpDir = mkTmp('desktop-csc-');
    const inline = 'MIIKvwIBAzCCCn8GCSqGSIb3DQEHAaCC/nAEggpsMIIKaDCCBR8'.repeat(60);

    assert.strictEqual(validateCerts.describeCertRef(inline).kind, 'inline');

    const issues = [];
    validateCerts.checkSigningCert(issues, inline, tmpDir, { env: ownEnv({ CSC_KEY_PASSWORD: 'hunter2' }) });
    assert.deepStrictEqual(issues, []);
  }));

  test('CSC_LINK carrying a URL is reported, not statted', step(() => {
    const tmpDir = mkTmp('desktop-csc-');
    const url = 'https://certs.example.com/dev-id.p12';

    assert.strictEqual(validateCerts.describeCertRef(url).kind, 'url');

    const issues = [];
    validateCerts.checkSigningCert(issues, url, tmpDir, { env: ownEnv({ CSC_KEY_PASSWORD: 'hunter2' }) });
    assert.deepStrictEqual(issues, []);
  }));

  // The env load leaves a path it found nowhere as it was typed, so a relative one is a missing file
  test('CSC_LINK naming a missing file is an error', step(() => {
    const tmpDir = mkTmp('desktop-csc-');

    const described = validateCerts.describeCertRef('config/certs/dev-id.p12');
    assert.strictEqual(described.kind, 'file');
    assert.strictEqual(described.exists, false);

    const issues = [];
    validateCerts.checkSigningCert(issues, 'config/certs/dev-id.p12', tmpDir, { env: ownEnv({ CSC_KEY_PASSWORD: 'hunter2' }) });
    assert.strictEqual(issues.length, 1);
    assert.strictEqual(issues[0].severity, 'error');
    assert.ok(issues[0].message.includes('CSC_LINK points to a missing file'), `expected ${JSON.stringify(issues[0].message)} to include ${JSON.stringify('CSC_LINK points to a missing file')}`);
    assert.ok(issues[0].message.includes('dev-id.p12'), `expected ${JSON.stringify(issues[0].message)} to name the file`);
  }));

  test('a secret pasted where a path goes is an error, and no line or issue shows any part of it', step((t) => {
    const tmpDir = mkTmp('desktop-pasted-');
    const env = ownEnv({ CSC_KEY_PASSWORD: 'any', APPLE_API_KEY_ID: 'ABCDE12345', APPLE_API_ISSUER: 'x' });
    const printed = captureConsole(t, ['log', 'warn', 'error']);

    for (const value of PASTED_SECRETS) {
      for (const [key, check] of [['CSC_LINK', validateCerts.checkSigningCert], ['APPLE_API_KEY', validateCerts.checkNotarizationKey]]) {
        const issues = [];
        check(issues, value, tmpDir, { env });

        const errors = issues.filter((issue) => issue.severity === 'error').map((issue) => issue.message);
        assert.ok(errors.some((message) => message.includes(key) && message.includes(`a value of ${value.length} characters`)), `${key}: ${errors.join('\n')}`);
        assert.deepStrictEqual(shownPieces(JSON.stringify(issues) + printed.join('\n'), value), []);
      }
    }
  }));

  // A certificate nobody can open signs nothing: a warning here would ship
  // an unsigned app.
  test('a cert of any shape without CSC_KEY_PASSWORD is an ERROR', step(() => {
    const tmpDir = mkTmp('desktop-csc-');
    const inline = 'MIIKvwIBAzCCCn8GCSqGSIb3DQEHAaCCCnAEggpsMIIKaDCCBR8'.repeat(60);

    const issues = [];
    validateCerts.checkSigningCert(issues, inline, tmpDir, { env: ownEnv(['CSC_KEY_PASSWORD']) });
    assert.strictEqual(issues.length, 1);
    assert.strictEqual(issues[0].severity, 'error');
    assert.ok(issues[0].message.includes('CSC_KEY_PASSWORD'), `expected ${JSON.stringify(issues[0].message)} to include ${JSON.stringify('CSC_KEY_PASSWORD')}`);
  }));

  // ── The three validity rungs, one rule ──────────────────────────────────
  // The manager's certificates walk and this step read the SAME function and
  // apply the same window, so a cert is never "fine" in one and stale in the
  // other.
  test('a real .p12 reports its expiry through the shared reader, and a healthy one raises nothing', step(() => {
    const { dir, p12Path, password } = stageSigningCert();

    const issues = [];
    validateCerts.checkSigningCert(issues, p12Path, dir, { env: ownEnv({ CSC_KEY_PASSWORD: password }) });
    assert.deepStrictEqual(issues, []);
  }));

  test('under 30 days WARNS, expired ERRORS, and a healthy date says nothing', step(() => {
    const days = (n) => ({ expiresAt: new Date(Date.now() + n * 86400000), daysLeft: n });

    assert.strictEqual(validateCerts.expiryRung('config/certs/dev-id.p12', days(200)), null);

    const soon = validateCerts.expiryRung('config/certs/dev-id.p12', days(10));
    assert.strictEqual(soon.severity, 'warn');
    assert.ok(soon.message.includes('expires in 10 day(s)'), `expected ${JSON.stringify(soon.message)} to include ${JSON.stringify('expires in 10 day(s)')}`);

    const expired = validateCerts.expiryRung('config/certs/dev-id.p12', days(-5));
    assert.strictEqual(expired.severity, 'error');
    assert.ok(expired.message.includes('EXPIRED on'), `expected ${JSON.stringify(expired.message)} to include ${JSON.stringify('EXPIRED on')}`);
    assert.ok(expired.message.includes('omega manage --service certificates'), `expected ${JSON.stringify(expired.message)} to include ${JSON.stringify('omega manage --service certificates')}`);

    // A profile with no date at all is not a finding
    assert.strictEqual(validateCerts.expiryRung('x.provisionprofile', null), null);
  }));

  test('a cert in a target folder whose name starts with two dots is named from the target, one outside it whole', step(() => {
    const projectRoot = mkTmp('desktop-target-');
    const outside = path.join(mkTmp('desktop-p12-'), 'dev-id.p12');
    const inside = path.join(projectRoot, '..certs', 'dev-id.p12');
    fs.mkdirSync(path.dirname(inside));

    const named = [inside, outside].map((file) => {
      fs.writeFileSync(file, 'no certificate');
      const issues = [];
      validateCerts.checkSigningCert(issues, file, projectRoot, { env: ownEnv({ CSC_KEY_PASSWORD: 'any' }) });
      return issues[0].message.split(': ')[0];
    });

    assert.deepStrictEqual(named, [path.join('..certs', 'dev-id.p12'), outside]);
  }));

  test('a .p12 whose password does not open it is an error, not a silent pass', step(() => {
    const { dir, p12Path } = stageSigningCert();

    const issues = [];
    validateCerts.checkSigningCert(issues, p12Path, dir, { env: ownEnv({ CSC_KEY_PASSWORD: 'the-wrong-password' }) });
    assert.strictEqual(issues.length, 1);
    assert.strictEqual(issues[0].severity, 'error');
  }));

  test('APPLE_API_KEY carrying an inline base64 key is reported, not statted', step(() => {
    const tmpDir = mkTmp('desktop-key-');
    const inline = 'LS0tLS1CRUdJTiBQUklWQVRFIEtFWS0tLS0tTUlHVEFnRUFNQk1HQnlxR1NNNDk'.repeat(50);

    assert.strictEqual(validateCerts.describeCertRef(inline).kind, 'inline');

    // An inline key has no filename, so the AuthKey_<id>.p8 cross-check has
    // nothing to read, while the id and issuer are still wanted.
    const issues = [];
    const env = ownEnv({ APPLE_API_KEY_ID: 'ABCDE12345', APPLE_API_ISSUER: '00000000-0000-0000-0000-000000000000' });
    validateCerts.checkNotarizationKey(issues, inline, tmpDir, { env });
    assert.deepStrictEqual(issues, []);
  }));

  test('an inline APPLE_API_KEY still wants its key id and issuer', step(() => {
    const tmpDir = mkTmp('desktop-key-');
    const inline = 'LS0tLS1CRUdJTiBQUklWQVRFIEtFWS0tLS0tTUlHVEFnRUFNQk1HQnlxR1NNNDk'.repeat(50);

    const issues = [];
    validateCerts.checkNotarizationKey(issues, inline, tmpDir, { env: ownEnv(['APPLE_API_KEY_ID', 'APPLE_API_ISSUER']) });

    assert.strictEqual(issues.length, 2);
    const said = issues.map((issue) => issue.message).join(' ');
    assert.ok(said.includes('APPLE_API_KEY_ID is missing'), `expected ${JSON.stringify(said)} to include ${JSON.stringify('APPLE_API_KEY_ID is missing')}`);
    assert.ok(said.includes('APPLE_API_ISSUER is missing'), `expected ${JSON.stringify(said)} to include ${JSON.stringify('APPLE_API_ISSUER is missing')}`);
  }));

  test('CSC_INSTALLER_LINK naming a missing file is an error', step(async () => {
    const issues = [];
    const env = { ...ownEnv(MAC_KEYS), CSC_INSTALLER_LINK: path.join(mkTmp('desktop-installer-'), 'installer.p12') };
    await withPlatform('darwin', () => validateCerts.checkMac(issues, {}, { execFn: () => Promise.resolve(''), env }));

    const found = issues.filter((issue) => issue.message.includes('CSC_INSTALLER_LINK points to a missing file'));
    assert.deepStrictEqual(found.map((issue) => issue.severity), ['error'], JSON.stringify(issues));
  }));

  test('APPLE_API_KEY naming a missing file is an error', step(() => {
    const tmpDir = mkTmp('desktop-key-');

    const issues = [];
    const env = ownEnv({ APPLE_API_KEY_ID: 'ABCDE12345', APPLE_API_ISSUER: 'x' });
    validateCerts.checkNotarizationKey(issues, path.join(tmpDir, 'config', 'certs', 'AuthKey.p8'), tmpDir, { env });

    assert.strictEqual(issues.length, 1);
    assert.strictEqual(issues[0].severity, 'error');
    assert.ok(issues[0].message.includes('APPLE_API_KEY points to a missing file'), `expected ${JSON.stringify(issues[0].message)} to include ${JSON.stringify('APPLE_API_KEY points to a missing file')}`);
  }));

  test('a real AuthKey file still gets the filename/key-id cross-check', step(() => {
    const tmpDir = mkTmp('desktop-key-');
    const keyFile = path.join(tmpDir, 'AuthKey_ABCDE12345.p8');
    fs.writeFileSync(keyFile, 'key');

    const issues = [];
    const env = ownEnv({ APPLE_API_KEY_ID: 'ZZZZZ99999', APPLE_API_ISSUER: 'x' });
    validateCerts.checkNotarizationKey(issues, keyFile, tmpDir, { env });

    assert.strictEqual(issues.length, 1);
    assert.ok(issues[0].message.includes('filename suggests key ID "ABCDE12345"'), `expected ${JSON.stringify(issues[0].message)} to include ${JSON.stringify('filename suggests key ID "ABCDE12345"')}`);
  }));

  // The boot derives CSC_LINK from the signing tree, so an unset key
  // here means the TREE has none. The line names where it looked and the
  // walk that fills it, and there is no `config/certs/` scan left to
  // contradict the build beside it.
  test('an unset CSC_LINK names the signing tree it looked in, never a certs-dir scan', step(async () => {
    const brand = mkTmp('desktop-brand-');
    fs.mkdirSync(path.join(brand, 'config'), { recursive: true });
    fs.writeFileSync(path.join(brand, 'config', 'omega.json5'), '{ brand: { id: "b" } }');
    const target = path.join(brand, 'targets', 'desktop');
    fs.mkdirSync(target, { recursive: true });
    // A .p12 sitting in the OLD dispersed location: nothing may read it.
    fs.mkdirSync(path.join(target, 'config', 'certs'), { recursive: true });
    fs.writeFileSync(path.join(target, 'config', 'certs', 'developer-id-application.p12'), 'stale');

    // The checker reads the config from the process' one cwd, with no seam to hand it a root.
    const cwd = process.cwd();
    process.chdir(target);
    try {
      const issues = [];
      await withPlatform('darwin', () => (
        validateCerts.checkMac(issues, { certificates: { providers: { apple: { teamId: 'TEAMTEST12' } } } }, { execFn: () => Promise.resolve(''), env: ownEnv(MAC_KEYS) })
      ));

      const csc = issues.find((issue) => issue.message.includes('CSC_LINK'));
      assert.ok(csc.message.includes('.omega/certificates/apple/certificates/DEVELOPER_ID_APPLICATION_G2.p12'), `expected ${JSON.stringify(csc.message)} to include ${JSON.stringify('.omega/certificates/apple/certificates/DEVELOPER_ID_APPLICATION_G2.p12')}`);
      assert.ok(csc.message.includes('omega manage --service certificates'), `expected ${JSON.stringify(csc.message)} to include ${JSON.stringify('omega manage --service certificates')}`);
      const said = issues.map((issue) => issue.message).join(' ');
      assert.ok(!said.includes('Found .p12 in config/certs/'), `expected ${JSON.stringify(said)} not to include ${JSON.stringify('Found .p12 in config/certs/')}`);
    } finally {
      process.chdir(cwd);
    }
  }));

  // electron-builder imports a CSC_LINK .p12 into its OWN temporary keychain,
  // so the login keychain answers nothing about that build: reading it would
  // fail a runner whose file rungs both passed. The Keychain rung belongs to
  // the no-CSC_LINK path alone.
  test('a CSC_LINK cert never consults the Keychain, and an unset one still does', step(async () => {
    const { dir, p12Path, password } = stageSigningCert();
    const apple = { certificates: { providers: { apple: { teamId: 'TEAMTEST12' } } } };
    // A machine with no Developer ID identity at all.
    const queried = [];
    const execFn = (command) => { queried.push(command); return Promise.resolve(''); };
    // The checker reads the config from the process' one cwd, with no seam to hand it a root.
    const cwd = process.cwd();
    process.chdir(dir);

    try {
      const withCert = [];
      const env = ownEnv({ CSC_LINK: p12Path, CSC_KEY_PASSWORD: password, APPLE_API_KEY: p12Path, APPLE_API_KEY_ID: 'ABCDE12345', APPLE_API_ISSUER: 'x' });
      await withPlatform('darwin', () => validateCerts.checkMac(withCert, apple, { execFn, env }));

      assert.deepStrictEqual(queried, []);
      assert.deepStrictEqual(withCert.filter((issue) => issue.severity === 'error'), []);

      const without = [];
      await withPlatform('darwin', () => validateCerts.checkMac(without, apple, { execFn, env: ownEnv(MAC_KEYS) }));

      const keychain = without.find((issue) => issue.message.includes('macOS Keychain'));
      assert.strictEqual(queried.length, 1);
      assert.strictEqual(keychain.severity, 'error');
    } finally {
      process.chdir(cwd);
    }
  }));

  // The gate the env schema already uses for the whole mac set: a brand
  // that declares no Apple signing owes no credential, so the finding is a
  // note rather than the rung that stops a deploy.
  test('the unsigned findings are ERRORS only when the config declares Apple signing', step(async () => {
    const tmpDir = mkTmp('desktop-gate-');
    // The checker reads the config from the process' one cwd, with no seam to hand it a root.
    const cwd = process.cwd();
    process.chdir(tmpDir);

    try {
      const declared = [];
      const undeclared = [];
      const execFn = () => Promise.resolve('');
      const env = ownEnv(MAC_KEYS);
      await withPlatform('darwin', async () => {
        await validateCerts.checkMac(declared, { certificates: { providers: { apple: { teamId: 'TEAMTEST12' } } } }, { execFn, env });
        await validateCerts.checkMac(undeclared, {}, { execFn, env });
      });

      const severityOf = (issues, key) => issues.find((issue) => issue.message.includes(key)).severity;
      assert.strictEqual(severityOf(declared, 'CSC_LINK'), 'error');
      assert.strictEqual(severityOf(declared, 'APPLE_API_KEY'), 'error');
      assert.strictEqual(severityOf(undeclared, 'CSC_LINK'), 'warn');
      assert.strictEqual(severityOf(undeclared, 'APPLE_API_KEY'), 'warn');
    } finally {
      process.chdir(cwd);
    }
  }));

  // The linux and windows legs of the build workflow blank the mac
  // credentials on purpose (they cannot sign for mac), so running the mac
  // rungs there only prints two warnings about material nobody put on that
  // leg. The rungs belong to the leg that ships mac, and to no other.
  test('off darwin the mac rungs do not run at all', step(async () => {
    const tmpDir = mkTmp('desktop-leg-');
    // The checker reads the config from the process' one cwd, with no seam to hand it a root.
    const cwd = process.cwd();
    process.chdir(tmpDir);

    try {
      const queried = [];
      const execFn = (command) => { queried.push(command); return Promise.resolve(''); };

      for (const platform of ['linux', 'win32']) {
        const issues = [];
        await withPlatform(platform, () => (
          validateCerts.checkMac(issues, { certificates: { providers: { apple: { teamId: 'TEAMTEST12' } } } }, { execFn, env: ownEnv(MAC_KEYS) })
        ));

        assert.deepStrictEqual(issues, []);
      }

      assert.deepStrictEqual(queried, []);
    } finally {
      process.chdir(cwd);
    }
  }));
});
