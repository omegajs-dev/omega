/**
 * signing-env tests: the ONE derivation of the Apple signing files.
 *
 * Real material only: openssl makes the key, the certificate and a real `.p12`
 * export, so the password gate is the actual container check the build runs,
 * not a stub of it. A key nobody typed is the brand's file, its company's or
 * nothing, and there are two ways a file can be there and unusable. A typed key
 * is a path found at the target, the brand or the company, or it is left as typed.
 */
const assert = require('node:assert/strict');
const { describe, test, mkTmp, ownEnv, runOk, PASTED_SECRETS } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');
const jetpack = require('fs-jetpack');

const { deriveSigningEnv, signingPathCandidates } = require('../../src/signing-env.js');

const appleTree = (root) => path.join(root, '.omega', 'certificates', 'apple');
const CERT_REL = path.join('certificates', 'DEVELOPER_ID_APPLICATION_G2.p12');

const PASSWORD = 'fixture-password';
const KEY_ID = 'FIXKEY1234';

// The keys that name a signing file, and a path a company's `.env` types for one
const FILE_KEYS = ['CSC_LINK', 'CSC_INSTALLER_LINK', 'APPLE_API_KEY'];
const TYPED = '.omega/certificates/apple/other.p12';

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
  return { ...ownEnv([...FILE_KEYS, 'CSC_KEY_PASSWORD', 'APPLE_API_KEY_ID']), OMEGA_HOME: home, ...vars };
}

/**
 * A brand monorepo on disk: `<root>/config/omega.json5` (findBrandRoot needs
 * it) and a desktop target under `targets/`. `company` stages a SECOND brand
 * whose `company/` folder (`companyDir`) this one inherits, registered in a temp machine
 * home so the resolver can find it. `alone` is a desktop project at the root itself, with
 * no `targets/`. `envWith(vars)` is an env on that home.
 */
function stage(t, { company = false, alone = false, config = {} } = {}) {
  const root = mkTmp('omega-brand-');
  const home = mkTmp('omega-home-');

  const brandConfig = { brand: { id: 'fixture-brand' }, ...config };
  jetpack.write(path.join(root, 'config', 'omega.json5'), JSON.stringify(brandConfig));

  const targetDir = alone ? root : path.join(root, 'targets', 'desktop');
  jetpack.dir(targetDir);

  let companyDir = null;
  if (company) {
    const parentRoot = path.join(root, '..', `parent-${path.basename(root)}`);
    t.after(() => fs.rmSync(parentRoot, { recursive: true, force: true }));

    companyDir = path.join(parentRoot, 'company');
    jetpack.write(path.join(parentRoot, 'config', 'omega.json5'), JSON.stringify({ brand: { id: 'parent-brand' } }));
    jetpack.dir(companyDir);

    // The machine registry is how a sibling's `company: { id }` resolves.
    jetpack.write(path.join(home, 'brands.json'), JSON.stringify({
      'parent-brand': { root: parentRoot, name: 'Parent', url: 'https://parent.test' },
    }));

    jetpack.write(path.join(root, 'config', 'omega.json5'), JSON.stringify({
      ...brandConfig,
      company: { id: 'parent-brand' },
    }));
  }

  return {
    root,
    targetDir,
    companyDir,
    brandTree: appleTree(root),
    companyTree: companyDir && appleTree(companyDir),
    envWith: (vars) => signingEnv(home, vars),
  };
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

  test('signing-env: a typed relative path becomes the company\'s file, the brand\'s own in its place, then the target\'s', (t) => {
    const { root, targetDir, companyDir, envWith } = stage(t, { company: true });

    // The weakest level first, so each file written next has to win over the ones already there
    for (const level of [companyDir, root, targetDir]) {
      const file = path.join(level, TYPED);
      jetpack.write(file, 'signing-bytes');

      for (const key of FILE_KEYS) {
        const env = envWith({ [key]: TYPED });
        const { derived, problems } = deriveSigningEnv({ env, targetDir });

        assert.deepStrictEqual({ value: env[key], derived, problems }, { value: file, derived: [{ key, value: file }], problems: [] });
      }
    }
  });

  test('signing-env: a typed full path to a file is used as it is', (t) => {
    const { targetDir, envWith } = stage(t);
    const file = path.join(mkTmp('omega-signing-elsewhere-'), 'other.p12');
    jetpack.write(file, 'signing-bytes');

    const env = envWith({ CSC_LINK: file });
    const { problems } = deriveSigningEnv({ env, targetDir });

    assert.deepStrictEqual({ value: env.CSC_LINK, problems }, { value: file, problems: [] });
  });

  test('signing-env: a typed path that names no file is a PROBLEM naming each place, and stays as it was typed', (t) => {
    const { root, targetDir, companyDir, envWith } = stage(t, { company: true });
    const full = path.join(root, 'elsewhere', 'other.p12');
    const everyLevel = [targetDir, root, companyDir].map((level) => path.join(level, TYPED));

    for (const [typed, places] of [[TYPED, everyLevel], [full, [full]]]) {
      const env = envWith({ CSC_LINK: typed });
      const { derived, problems } = deriveSigningEnv({ env, targetDir });

      assert.deepStrictEqual(problems.map(({ key, reason }) => [key, reason]), [['CSC_LINK', `no file at ${places.join(' or ')}`]]);
      assert.deepStrictEqual({ value: env.CSC_LINK, derived }, { value: typed, derived: [] });
    }
  });

  test('signing-env: a secret pasted where a path goes is a PROBLEM that shows no part of it', (t) => {
    const { targetDir, envWith } = stage(t);

    for (const key of FILE_KEYS) {
      for (const pasted of PASTED_SECRETS) {
        const { problems } = deriveSigningEnv({ env: envWith({ [key]: pasted }), targetDir });

        assert.deepStrictEqual(problems.map((problem) => [problem.key, problem.reason]), [
          [key, `no file for a value of ${pasted.length} characters, not shown because it looks like no file name`],
        ]);
      }
    }
  });

  // A project with no brand around it: its own config names the company
  test('signing-env: a desktop project used alone is asked first, then the company its config names', (t) => {
    const { targetDir, companyDir, envWith } = stage(t, { company: true, alone: true });

    for (const level of [companyDir, targetDir]) {
      const file = path.join(level, TYPED);
      jetpack.write(file, 'signing-bytes');

      const env = envWith({ CSC_LINK: TYPED });
      deriveSigningEnv({ env, targetDir });
      assert.strictEqual(env.CSC_LINK, file);
    }
  });

  test('signing-env: a typed path that climbs out with ../ throws naming its key and it, the other keys derived first', (t) => {
    const { targetDir, brandTree, envWith } = stage(t);
    const typed = '../certs/other.p12';
    const authKey = path.join(brandTree, `AuthKey_${KEY_ID}.p8`);
    jetpack.write(path.join(targetDir, typed), 'signing-bytes');
    jetpack.write(authKey, 'authkey-bytes');

    const env = envWith({ CSC_LINK: typed, APPLE_API_KEY_ID: KEY_ID });
    assert.throws(() => deriveSigningEnv({ env, targetDir }), (error) => {
      assert.ok(error.message.startsWith('CSC_LINK: ') && error.message.includes(typed), error.message);
      // A command prints a refusal's message alone, with no stack trace
      assert.deepStrictEqual({ code: error.code, refusal: error.refusal }, { code: 'LEVEL_PATH', refusal: true });
      return true;
    });
    assert.strictEqual(env.APPLE_API_KEY, authKey);
  });

  test('signing-env: a web address, a data: value and the file as base64 are never taken for a path', (t) => {
    const { targetDir, envWith } = stage(t);
    // A real certificate's base64 nearly always holds a `/`, the mark of a path
    const base64 = 'MIIKvwIBAzCC/n8G'.repeat(20);

    for (const value of ['https://certs.example.com/dev-id.p12', `data:application/x-pkcs12;base64,${base64}`, base64, base64.match(/.{1,64}/g).join('\n')]) {
      const env = envWith({ CSC_LINK: value });
      const { derived, problems } = deriveSigningEnv({ env, targetDir });

      assert.deepStrictEqual({ value: env.CSC_LINK, derived, problems }, { value, derived: [], problems: [] });
    }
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
