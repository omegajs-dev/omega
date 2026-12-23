/**
 * signing-env tests: the ONE derivation of CSC_LINK and APPLE_API_KEY.
 *
 * Real material only: openssl makes the key, the certificate and a real `.p12`
 * export, so the password gate is the actual container check the build runs,
 * not a stub of it. The cases are the four rungs the desktop signing lookup
 * always had (explicit env wins, the brand's file, its company's, nothing set) plus
 * the two ways a file can be there and unusable.
 */
const assert = require('node:assert/strict');
const { describe, test, mkTmp, ownEnv, runOk } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');
const jetpack = require('fs-jetpack');

const { deriveSigningEnv, signingPathCandidates, CERT_REL } = require('../../src/signing-env.js');

const appleTree = (root) => path.join(root, '.omega', 'certificates', 'apple');

const PASSWORD = 'fixture-password';
const KEY_ID = 'FIXKEY1234';

// ─── Real openssl material: a key, a self-signed cert, and a real .p12 ──────
const FIXTURE_DIR = mkTmp('omega-signing-env-');
runOk('openssl', [
  'req', '-x509', '-nodes', '-newkey', 'rsa:2048', '-keyout', `${FIXTURE_DIR}/private.key`,
  '-out', `${FIXTURE_DIR}/cert.pem`, '-days', '365', '-subj', '/CN=Fixture/C=US',
]);
runOk('openssl', [
  'pkcs12', '-export', '-legacy', '-inkey', `${FIXTURE_DIR}/private.key`, '-in', `${FIXTURE_DIR}/cert.pem`,
  '-out', `${FIXTURE_DIR}/fixture.p12`, '-passout', `pass:${PASSWORD}`,
]);
const P12 = jetpack.read(path.join(FIXTURE_DIR, 'fixture.p12'), 'buffer');

/** A case's own env: no signing key of this machine's, its machine home at `home`, then `vars`. */
function signingEnv(home, vars = {}) {
  return { ...ownEnv(['CSC_LINK', 'CSC_KEY_PASSWORD', 'APPLE_API_KEY', 'APPLE_API_KEY_ID']), OMEGA_HOME: home, ...vars };
}

/**
 * A brand monorepo on disk: `<root>/config/omega.json5` (findBrandRoot needs
 * it) and a desktop target under `targets/`. `company` stages a SECOND brand
 * whose `company/` tree this one inherits, registered in a temp machine home so
 * the resolver can find it. `envWith(vars)` is an env on that home.
 */
function stage(t, { company = false, config = {} } = {}) {
  const root = mkTmp('omega-brand-');
  const home = mkTmp('omega-home-');

  const brandConfig = { brand: { id: 'fixture-brand' }, ...config };
  jetpack.write(path.join(root, 'config', 'omega.json5'), JSON.stringify(brandConfig));

  const targetDir = path.join(root, 'targets', 'desktop');
  jetpack.dir(targetDir);

  let companyTree = null;
  if (company) {
    const parentRoot = path.join(root, '..', `parent-${path.basename(root)}`);
    t.after(() => fs.rmSync(parentRoot, { recursive: true, force: true }));

    jetpack.write(path.join(parentRoot, 'config', 'omega.json5'), JSON.stringify({ brand: { id: 'parent-brand' } }));
    jetpack.dir(path.join(parentRoot, 'company'));

    // The machine registry is how a sibling's `company: { id }` resolves.
    jetpack.write(path.join(home, 'brands.json'), JSON.stringify({
      'parent-brand': { root: parentRoot, name: 'Parent', url: 'https://parent.test' },
    }));

    jetpack.write(path.join(root, 'config', 'omega.json5'), JSON.stringify({
      ...brandConfig,
      company: { id: 'parent-brand' },
    }));

    companyTree = appleTree(path.join(parentRoot, 'company'));
  }

  return { root, targetDir, brandTree: appleTree(root), companyTree, envWith: (vars) => signingEnv(home, vars) };
}

describe('signing-env', () => {
  test('signing-env: derives CSC_LINK from the BRAND tree when the password opens it', (t) => {
    const { targetDir, brandTree, envWith } = stage(t);
    jetpack.write(path.join(brandTree, CERT_REL), P12);

    const env = envWith({ CSC_KEY_PASSWORD: PASSWORD });
    const { derived, problems } = deriveSigningEnv({ env, targetDir });

    assert.deepStrictEqual(problems, []);
    assert.deepStrictEqual(derived, [{ key: 'CSC_LINK', value: path.join(brandTree, CERT_REL) }]);
    assert.strictEqual(env.CSC_LINK, path.join(brandTree, CERT_REL));
    assert.ok(path.isAbsolute(env.CSC_LINK), 'the derived path is absolute');
  });

  test('signing-env: the brand\'s .p12 wins over its company\'s, and the company\'s answers a brand without one', (t) => {
    const { targetDir, brandTree, companyTree, envWith } = stage(t, { company: true });
    jetpack.write(path.join(companyTree, CERT_REL), P12);

    const alone = envWith({ CSC_KEY_PASSWORD: PASSWORD });
    deriveSigningEnv({ env: alone, targetDir });
    assert.strictEqual(alone.CSC_LINK, path.join(companyTree, CERT_REL));

    jetpack.write(path.join(brandTree, CERT_REL), P12);
    const both = envWith({ CSC_KEY_PASSWORD: PASSWORD });
    deriveSigningEnv({ env: both, targetDir });
    assert.strictEqual(both.CSC_LINK, path.join(brandTree, CERT_REL));
  });

  test('signing-env: a brand holding only the API key and a company holding only the .p12 each answer for their own', (t) => {
    const { targetDir, brandTree, companyTree, envWith } = stage(t, { company: true });
    jetpack.write(path.join(brandTree, `AuthKey_${KEY_ID}.p8`), 'authkey-bytes');
    jetpack.write(path.join(companyTree, CERT_REL), P12);

    const { derived } = deriveSigningEnv({ env: envWith({ CSC_KEY_PASSWORD: PASSWORD, APPLE_API_KEY_ID: KEY_ID }), targetDir });

    assert.deepStrictEqual(derived, [
      { key: 'CSC_LINK', value: path.join(companyTree, CERT_REL) },
      { key: 'APPLE_API_KEY', value: path.join(brandTree, `AuthKey_${KEY_ID}.p8`) },
    ]);
  });

  test('signing-env: an explicit CSC_LINK always wins and is never overwritten', (t) => {
    const { targetDir, brandTree, envWith } = stage(t);
    jetpack.write(path.join(brandTree, CERT_REL), P12);

    const env = envWith({ CSC_LINK: 'config/certs/mine.p12', CSC_KEY_PASSWORD: PASSWORD });
    const { derived } = deriveSigningEnv({ env, targetDir });

    assert.deepStrictEqual(derived, []);
    assert.strictEqual(env.CSC_LINK, 'config/certs/mine.p12');
  });

  test('signing-env: a .p12 the password does not open is a PROBLEM, and the key stays unset', (t) => {
    const { targetDir, brandTree, envWith } = stage(t);
    jetpack.write(path.join(brandTree, CERT_REL), P12);

    const env = envWith({ CSC_KEY_PASSWORD: 'the-wrong-password' });
    const { derived, problems } = deriveSigningEnv({ env, targetDir });

    assert.deepStrictEqual(derived, []);
    assert.strictEqual(env.CSC_LINK, undefined, 'Keychain discovery stays the default');
    assert.strictEqual(problems.length, 1);
    assert.strictEqual(problems[0].key, 'CSC_LINK');
    assert.match(problems[0].reason, /CSC_KEY_PASSWORD does not open/);
  });

  test('signing-env: a .p12 with no CSC_KEY_PASSWORD at all is a PROBLEM, not a silent skip', (t) => {
    const { targetDir, brandTree, envWith } = stage(t);
    jetpack.write(path.join(brandTree, CERT_REL), P12);

    const { derived, problems } = deriveSigningEnv({ env: envWith(), targetDir });

    assert.deepStrictEqual(derived, []);
    assert.strictEqual(problems.length, 1);
    assert.match(problems[0].reason, /CSC_KEY_PASSWORD is unset/);
  });

  test('signing-env: no tree at all derives nothing and reports nothing', (t) => {
    const { targetDir, envWith } = stage(t);

    assert.deepStrictEqual(deriveSigningEnv({ env: envWith({ CSC_KEY_PASSWORD: PASSWORD }), targetDir }), { derived: [], problems: [] });
  });

  test('signing-env: APPLE_API_KEY is derived from AuthKey_<id>.p8, and an unset id skips the key', (t) => {
    const { targetDir, brandTree, envWith } = stage(t);
    jetpack.write(path.join(brandTree, `AuthKey_${KEY_ID}.p8`), 'authkey-bytes');

    const withoutId = envWith();
    assert.deepStrictEqual(deriveSigningEnv({ env: withoutId, targetDir }).derived, []);
    assert.strictEqual(withoutId.APPLE_API_KEY, undefined, 'no id means no filename to look for');

    const env = envWith({ APPLE_API_KEY_ID: KEY_ID });
    const { derived } = deriveSigningEnv({ env, targetDir });

    assert.deepStrictEqual(derived, [{ key: 'APPLE_API_KEY', value: path.join(brandTree, `AuthKey_${KEY_ID}.p8`) }]);
  });

  test('signing-env: a target outside a brand derives nothing', () => {
    const outside = mkTmp('omega-loose-');
    const home = mkTmp('omega-home-');

    assert.deepStrictEqual(deriveSigningEnv({ env: signingEnv(home, { CSC_KEY_PASSWORD: PASSWORD }), targetDir: outside }), { derived: [], problems: [] });
    assert.deepStrictEqual(signingPathCandidates({ env: signingEnv(home), targetDir: outside }), []);
  });

  test('signing-env: the candidate paths name both levels, the brand\'s first', (t) => {
    const { targetDir, brandTree, companyTree, envWith } = stage(t, { company: true });

    const candidates = signingPathCandidates({ env: envWith({ APPLE_API_KEY_ID: KEY_ID }), targetDir });

    assert.deepStrictEqual(candidates.map((entry) => entry.key), ['CSC_LINK', 'APPLE_API_KEY']);
    assert.deepStrictEqual(candidates[0].paths, [path.join(brandTree, CERT_REL), path.join(companyTree, CERT_REL)]);
    assert.deepStrictEqual(candidates[1].paths, [
      path.join(brandTree, `AuthKey_${KEY_ID}.p8`),
      path.join(companyTree, `AuthKey_${KEY_ID}.p8`),
    ]);
  });
});
