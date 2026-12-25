/**
 * Account service tests: the users operation against real Auth and Firestore
 * emulators, each case in a project of its own, the password channels, the
 * owner's hook files and the custom-token signing real, and what a refused change
 * holds back. The brand's deployed backend is a server on this machine that takes
 * the two calls the service makes as a user. The emulator cases fail without the
 * firebase CLI or a JVM.
 */
const assert = require('node:assert/strict');
const { describe, test, before, after, mkTmp, ownEnv, captureConsole, needs } = require('@omega.js/devkit/test');
const { mkdirSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { stripVTControlCharacters } = require('node:util');
const { generateKeyPairSync, createVerify } = require('node:crypto');
const jetpack = require('fs-jetpack');
const { SERVICE_ACCOUNT_REL } = require('@omega.js/devkit/service-account');

const { SERVICE_ORDER, OPERATIONS, DEFAULTS } = require('../../../src/config.js');
const { derivePassword } = require('../../../src/services/account/lib/password.js');
const { passwordEnvVar } = require('../../../src/services/account/lib/resolve-password.js');
const { createAuthAdmin, CUSTOM_TOKEN_AUD } = require('../../../src/lib/auth-admin.js');
const { writeEnvValue } = require('../../../src/lib/env-secret.js');
const service = require('../../../src/services/account/index.js');
const { ended, wordsOf, assertRefusedAlone, unsaid } = require('../../lib/changes.js');
const { startProjects, DENIED, UNAVAILABLE } = require('../../lib/emulator-projects.js');
const { liveSite } = require('../../lib/live-site.js');

const SEED = 'fixture-seed';
const DOMAIN = 'fixture-brand.test';
const EMAIL = `support@${DOMAIN}`;
const PASSWORD = derivePassword(SEED, EMAIL, DOMAIN);
const DRIFTED = 'a-password-from-before';

const UID = 'uid-support';
const USER_PATH = `users/${UID}`;
const ADMIN_DOC = { roles: { admin: true }, subscription: { product: { id: 'pro', name: 'Pro' } } };

const SIGNUP = `https://api.${DOMAIN}/omega/user/signup`;
const CONTACT = `https://api.${DOMAIN}/omega/marketing/contact`;

// What the user document of a new account holds, on a brand whose highest plan is Pro
const NEW_ADMIN = { roles: { admin: true }, subscription: { product: { id: 'pro', name: 'Pro' }, status: 'active' } };

// Google's answer to an account whose password its project's policy does not take
const WEAK_PASSWORD = { code: 400, message: 'PASSWORD_DOES_NOT_MEET_REQUIREMENTS : Missing password requirements: [Password must contain a numeric character]' };

// To a wrong password in a project that hides which addresses it knows: omega turns that on, the emulator's projects have it off
const WRONG_LOGIN = { code: 400, message: 'INVALID_LOGIN_CREDENTIALS' };

// To a web key that works on the brand's website alone
const WEBSITE_KEY = { code: 403, message: 'Requests from referer <empty> are blocked.', status: 'PERMISSION_DENIED' };

// To any write in a project whose Firestore was never made
const NO_DATABASE = { code: 404, message: 'The database (default) does not exist for project fixture-project.', status: 'NOT_FOUND' };

const CHECK = 'accounts:signInWithPassword';

// ─── Fixtures ────────────────────────────────────────────────────────────────

function stageBrand() {
  return mkTmp('omega-account-');
}

function brandConfig({ account, admins, products, cloud, url } = {}) {
  const config = {
    brand: { id: 'fixture-brand', name: 'Fixture Brand', url: url !== undefined ? url : `https://${DOMAIN}` },
    targets: { web: { type: 'web' }, backend: { type: 'backend' } },
    // The Firebase web API key comes from config: the cloud service's
    // sdk-config writeback is what puts it there
    cloud: cloud || { shared: false, config: { apiKey: 'fixture-api-key' } },
    payment: {
      products: products !== undefined ? products : [
        { id: 'basic', name: 'Basic' },
        { id: 'pro', name: 'Pro' },
      ],
    },
  };
  if (account !== undefined) {
    config.account = account;
  } else {
    config.account = {
      enabled: true,
      admins: admins || [{ email: 'support@{domain}', account: true, marketing: true }],
    };
  }
  return config;
}

/**
 * One run on an env of its own: the seed (null removes it) and the case's other `vars`. With a
 * `project` the brand holds its service account, and a configured web key is that project's.
 */
function runService(config, { root = stageBrand(), project, options = {}, seed = SEED, vars = {} } = {}) {
  if (project) {
    jetpack.write(join(root, SERVICE_ACCOUNT_REL), project.serviceAccount);
    if (config.cloud.config) config.cloud.config.apiKey = project.apiKey;
  }

  return service.run({
    brandId: 'fixture-brand',
    brandRoot: root,
    brandConfig: config,
    operations: OPERATIONS.account,
    options: { env: ownEnv({ ACCOUNT_PASSWORD_SEED: seed ?? undefined, ...vars }), ...options },
    serviceData: {},
  });
}

/** Who the brand's backend was called as: the uid of the ID token, then the one in the body. */
function calledAs({ headers, body }) {
  const [, payload] = headers.authorization.replace('Bearer ', '').split('.');
  return [JSON.parse(Buffer.from(payload, 'base64url')).user_id, JSON.parse(body).uid];
}

/** Write a hook file under a root's config/hooks/ tree. */
function writeHook(root, hookPath, source) {
  const file = `${join(root, 'config', 'hooks', ...hookPath.split('/'))}.js`;
  jetpack.write(file, source);
  return file;
}

describe('account', () => {
  // ─── Registry / defaults / password pins ─────────────────────────────────────
  test('account: registered after update, before testing, with the users operation', () => {
    assert.strictEqual(SERVICE_ORDER[SERVICE_ORDER.indexOf('update') + 1], 'account');
    assert.strictEqual(SERVICE_ORDER[SERVICE_ORDER.indexOf('account') + 1], 'migrations');
    assert.deepStrictEqual(OPERATIONS.account.map((o) => o.name), ['users']);
    assert.deepStrictEqual(DEFAULTS.account, {
      enabled: true,
      admins: [{ email: 'support@{domain}', account: true, marketing: true }],
    });
  });

  test('account: derivePassword is deterministic with guaranteed complexity classes', () => {
    assert.strictEqual(derivePassword(SEED, EMAIL, DOMAIN), PASSWORD);
    assert.match(PASSWORD, /^A1![A-Za-z0-9_-]{20}$/);
  });

  test('account: derivePassword varies per email, domain, and seed', () => {
    assert.notStrictEqual(derivePassword(SEED, 'other@x.com', DOMAIN), PASSWORD);
    assert.notStrictEqual(derivePassword(SEED, EMAIL, 'other-brand.test'), PASSWORD);
    assert.notStrictEqual(derivePassword('other-seed', EMAIL, DOMAIN), PASSWORD);
  });

  test('account: derivePassword uses the apex domain so subdomains do not rotate passwords', () => {
    const base = derivePassword(SEED, EMAIL, 'mybrand.com');
    assert.strictEqual(derivePassword(SEED, EMAIL, 'www.mybrand.com'), base);
    assert.strictEqual(derivePassword(SEED, EMAIL, 'api.mybrand.com'), base);
  });

  test('account: custom tokens carry the Firebase audience and uid, signed by the service account', () => {
    const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const client = createAuthAdmin({
      project_id: 'fixture-project',
      client_email: 'sa@fixture-project.iam.gserviceaccount.com',
      private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    });

    const token = client.createCustomToken('uid-42');
    const [header, payload, signature] = token.split('.');

    assert.deepStrictEqual(JSON.parse(Buffer.from(header, 'base64url')), { alg: 'RS256', typ: 'JWT' });
    const claims = JSON.parse(Buffer.from(payload, 'base64url'));
    assert.strictEqual(claims.aud, CUSTOM_TOKEN_AUD);
    assert.strictEqual(claims.uid, 'uid-42');
    assert.strictEqual(claims.iss, 'sa@fixture-project.iam.gserviceaccount.com');
    assert.strictEqual(claims.sub, claims.iss);

    const verifier = createVerify('SHA256');
    verifier.update(`${header}.${payload}`);
    assert.strictEqual(verifier.verify(publicKey, Buffer.from(signature, 'base64url')), true);
  });

  // ─── env-secret shared lib ───────────────────────────────────────────────────
  test('env-secret: writeEnvValue appends to a fresh .env and replaces in place on rerun', () => {
    const root = stageBrand();

    // Writes converge onto the marker sections (env/order.test.js owns the
    // layout contract): this test pins the value semantics only
    writeEnvValue({ brandRoot: root }, 'FIXTURE_SECRET', 'first');
    assert.match(jetpack.read(join(root, '.env')), /^FIXTURE_SECRET="first"$/m);

    jetpack.write(join(root, '.env'), 'OTHER_VAR="keep"\nFIXTURE_SECRET="first"\nTRAILING_VAR="keep"\n');
    writeEnvValue({ brandRoot: root }, 'FIXTURE_SECRET', 'second');
    const env = jetpack.read(join(root, '.env'));
    assert.match(env, /^FIXTURE_SECRET="second"$/m);
    assert.doesNotMatch(env, /"first"/);
    assert.match(env, /^OTHER_VAR="keep"$/m);
    assert.match(env, /^TRAILING_VAR="keep"$/m);
  });

  test('account: passwordEnvVar maps an email to its OMEGA_ACCOUNT_PASSWORD__* pin', () => {
    assert.strictEqual(passwordEnvVar('support@acme.com'), 'OMEGA_ACCOUNT_PASSWORD__SUPPORT_ACME_COM');
    assert.strictEqual(passwordEnvVar('ian.wiedenman@gmail.com'), 'OMEGA_ACCOUNT_PASSWORD__IAN_WIEDENMAN_GMAIL_COM');
  });

  // ─── Setup / skip semantics ──────────────────────────────────────────────────
  test('account: account.enabled = false skips the service', async () => {
    const result = await runService(brandConfig({ account: { enabled: false } }));
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /account\.enabled/);
  });

  test('account: scalar account: false skips the service', async () => {
    const result = await runService(brandConfig({ account: false }));
    assert.strictEqual(result.status, 'skipped');
  });

  test('account: no backend target skips the service', async () => {
    const config = brandConfig();
    delete config.targets.backend;
    const result = await runService(config);
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /no backend target/);
  });

  test('account: shared Firebase project skips the service', async () => {
    const result = await runService(brandConfig({ cloud: { shared: true } }));
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /shared Firebase project/);
  });

  test('account: missing brand.url skips the service', async () => {
    const result = await runService(brandConfig({ url: '' }));
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /no brand\.url/);
  });

  test('account: a default Pages brand.url is no domain, so setup skips with the one reason before it looks for a credential', async () => {
    const result = await runService(brandConfig({ url: 'https://dreamr-design.github.io/dreamr-web' }));

    assert.strictEqual(result.status, 'skipped');
    assert.strictEqual(result.reason, 'brand.url is the hosting provider\'s default address (dreamr-design.github.io): no domain to manage');
  });

  test('account: empty admins list skips the service', async () => {
    const result = await runService(brandConfig({ account: { enabled: true, admins: [] } }));
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /no account\.admins/);
  });

  test('account: missing service account skips with firebase-service guidance', async () => {
    const root = stageBrand();
    const result = await runService(brandConfig(), { root });
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /\.omega\/secrets\/service-account\.json.*cloud service/);
    // The skip happened before seed resolution: nothing written
    assert.strictEqual(jetpack.exists(join(root, '.env')), false);
  });

  describe('on the emulators', { skip: needs('firebase', 'java') }, () => {
    let google;
    before(async () => { google = await startProjects('account'); });
    after(() => google?.stop());

    /**
     * The case's project and the brand's backend. The project holds the one admin, converged but
     * for the `password` and `doc` given (a null `password`: no account, a null `doc`: no document),
     * and the backend answers its signup call `signup` and its marketing call `contact`.
     */
    async function stage(t, { password = PASSWORD, doc = ADMIN_DOC, signup = 200, contact = 200 } = {}) {
      const project = google.project();
      if (password) await project.addUser({ uid: UID, email: EMAIL, password, google: true });
      if (doc) await project.seed(USER_PATH, doc);

      const backend = await liveSite(t, { [SIGNUP]: signup, [CONTACT]: contact });
      google.site = backend;
      t.after(() => { google.site = null; });
      return { project, backend };
    }

    // ─── Owner password channels (env → hook → seed) ─────────────────────────────
    test('account: generates ACCOUNT_PASSWORD_SEED, persists it to .env, and derives from it', async (t) => {
      const root = stageBrand();
      const { project } = await stage(t, { password: DRIFTED });

      const env = ownEnv(['ACCOUNT_PASSWORD_SEED']);
      const result = await runService(brandConfig(), { root, project, options: { env } });
      assert.strictEqual(result.status, 'success');

      const envContent = jetpack.read(join(root, '.env'));
      const seedMatch = envContent.match(/^ACCOUNT_PASSWORD_SEED="([A-Za-z0-9_-]{32})"$/m);
      assert.ok(seedMatch, '.env should carry the generated seed');
      assert.ok(env.ACCOUNT_PASSWORD_SEED === seedMatch[1], 'the run\'s env holds the seed the .env does');

      // The password pushed to Firebase Auth derives from the seed just persisted
      assert.strictEqual(await project.signIn(EMAIL, derivePassword(seedMatch[1], EMAIL, DOMAIN)), UID);
    });

    test('account: an env-pinned password wins and no seed is ever generated', async (t) => {
      const root = stageBrand();
      const { project } = await stage(t, { password: 'EnvPinned1!' });

      const result = await runService(brandConfig(), { root, project, seed: null, vars: { [passwordEnvVar(EMAIL)]: 'EnvPinned1!' } });

      assert.strictEqual(result.status, 'success');
      assert.deepStrictEqual(project.writes(), [], 'the account already had the pinned password');
      // Fully env-covered → the lazy seed channel never materializes
      assert.strictEqual(jetpack.exists(join(root, '.env')), false);
    });

    test('account: a real brand hook supplies the password (formula over email/domain/apex/brand)', async (t) => {
      const root = stageBrand();
      writeHook(root, 'account/password', `
    export default ({ email, domain, apex, brand }) =>
      \`Hk1!\${brand.id}:\${email.split('@')[0]}:\${apex}:\${domain === apex}\`;
  `);
      const { project } = await stage(t, { password: DRIFTED });

      const result = await runService(brandConfig(), { root, project, seed: null });

      assert.strictEqual(result.status, 'success');
      assert.strictEqual(await project.signIn(EMAIL, `Hk1!fixture-brand:support:${DOMAIN}:true`), UID);
      // Fully hook-covered → no seed written
      assert.strictEqual(jetpack.exists(join(root, '.env')), false);
    });

    test('account: the env pin beats the hook', async (t) => {
      const root = stageBrand();
      writeHook(root, 'account/password', 'export default () => "HookLoses1!";\n');
      const { project } = await stage(t, { password: DRIFTED });

      await runService(brandConfig(), { root, project, seed: null, vars: { [passwordEnvVar(EMAIL)]: 'EnvWins1!' } });

      assert.strictEqual(await project.signIn(EMAIL, 'EnvWins1!'), UID);
    });

    test('account: a company hook covers a brand that names one (the formula lives in the company\'s own tree)', async (t) => {
      // The company tree lives inside the PARENT brand's repo, and the
      // machine registry line is what says where the parent is.
      const parentRoot = stageBrand();
      mkdirSync(join(parentRoot, 'config'), { recursive: true });
      writeFileSync(join(parentRoot, 'config', 'omega.json5'), "{ brand: { id: 'fixture-co' }, company: { id: 'self' } }");
      writeHook(join(parentRoot, 'company'), 'account/password', 'export default ({ email, brand }) => `Co1!${brand.id}/${email}`;\n');

      const root = stageBrand();
      mkdirSync(join(root, 'config'), { recursive: true });
      writeFileSync(join(root, 'config', 'omega.json5'), "{ brand: { id: 'fixture-brand' }, company: { id: 'fixture-co' } }");

      const home = stageBrand();
      writeFileSync(join(home, 'brands.json'), JSON.stringify({ 'fixture-co': { root: parentRoot } }));
      const { project } = await stage(t, { password: DRIFTED });
      const result = await runService(brandConfig(), { root, project, seed: null, vars: { OMEGA_HOME: home } });

      assert.strictEqual(result.status, 'success');
      assert.strictEqual(await project.signIn(EMAIL, `Co1!fixture-brand/${EMAIL}`), UID);
      assert.strictEqual(jetpack.exists(join(root, '.env')), false);
    });

    test('account: a hook returning an invalid password fails the service naming the hook file', async (t) => {
      const root = stageBrand();
      writeHook(root, 'account/password', 'export default () => "x";\n');
      const { project } = await stage(t);

      const result = await runService(brandConfig(), { root, project, seed: null });

      assert.strictEqual(result.status, 'error');
      assert.match(result.error, /account\/password.*invalid password for support@fixture-brand\.test/);
      assert.strictEqual(await project.signIn(EMAIL, PASSWORD), UID, 'the account keeps its password');
    });

    test('account: a marketing-only list never touches the password channels: no seed written', async (t) => {
      const root = stageBrand();
      const { project } = await stage(t, { doc: null });

      const result = await runService(brandConfig({ admins: [{ email: EMAIL, marketing: true }] }), { root, project, seed: null });

      assert.strictEqual(result.status, 'success');
      assert.strictEqual(jetpack.exists(join(root, '.env')), false);
    });

    // ─── Convergence / mutations ─────────────────────────────────────────────────
    test('account: a converged brand is a zero-mutation no-op with only the marketing push', async (t) => {
      const { project, backend } = await stage(t);
      const result = await runService(brandConfig(), { project });

      assert.strictEqual(result.status, 'success');
      assert.strictEqual(result.state, null);
      assert.deepStrictEqual(project.writes(), []);
      assert.deepStrictEqual(backend.calls, [CONTACT]);
      assert.strictEqual(backend.requests[0].method, 'PUT');
      assert.deepStrictEqual(calledAs(backend.requests[0]), [UID, UID]);
      assert.deepStrictEqual(ended(result), ['made']);
    });

    test('account: the admin audit judges the documents that hold roles.admin, and no other', async (t) => {
      const { project } = await stage(t);
      await project.addUser({ uid: 'uid-member', email: 'member@example.com', password: DRIFTED });
      await project.seed('users/uid-member', { roles: { admin: false } });
      await project.seed('users/uid-plain', { email: 'plain@example.com' });

      const result = await runService(brandConfig(), { project });

      assert.strictEqual(result.status, 'success');
      assert.ok(project.reads().includes('runQuery'), 'the audit ran');
    });

    test('account: a drifted password is updated to the derived value', async (t) => {
      const { project } = await stage(t, { password: DRIFTED });

      const result = await runService(brandConfig(), { project });

      assert.strictEqual(result.status, 'success');
      assert.strictEqual(await project.signIn(EMAIL, PASSWORD), UID);
      assert.strictEqual(await project.signIn(EMAIL, DRIFTED), null, 'and the old one is refused');
    });

    test('account: a missing account is created, gets admin + plan, and completes signup', async (t) => {
      const { project, backend } = await stage(t, { password: null, doc: null });

      const result = await runService(brandConfig(), { project });

      assert.strictEqual(result.status, 'success');
      const uid = await project.signIn(EMAIL, PASSWORD);
      assert.ok(uid, 'the new account has the derived password');
      assert.deepStrictEqual(await project.read(`users/${uid}`), NEW_ADMIN);
      // Fresh creates rely on signup for marketing inference: no direct sync
      assert.deepStrictEqual(backend.calls, [SIGNUP]);
      assert.strictEqual(backend.requests[0].method, 'POST');
      assert.deepStrictEqual(calledAs(backend.requests[0]), [uid, uid]);
      assert.deepStrictEqual([...new Set(ended(result))], ['made']);
    });

    test('account: creation without a Firebase API key warns and skips the signup call', async (t) => {
      const { project, backend } = await stage(t, { password: null, doc: null });

      // No cloud.config.apiKey → password verification and backend calls degrade
      const result = await runService(brandConfig({ cloud: { shared: false } }), { project });

      assert.strictEqual(result.status, 'warned');
      assert.deepStrictEqual(backend.calls, []);
      assert.ok(await project.signIn(EMAIL, PASSWORD), 'the account is there');
    });

    // ─── What is refused ─────────────────────────────────────────────────────────
    test('account: one refused account of three gets no role, no plan and no signup call; the other two are done, the look for admins runs last, and no password is told', async (t) => {
      const { project, backend } = await stage(t, { password: null, doc: null });
      const lines = captureConsole(t, ['log', 'warn', 'error']);
      const emails = ['first', 'refused', 'third'].map((name) => `${name}@${DOMAIN}`);
      const passwords = emails.map((email) => derivePassword(SEED, email, DOMAIN));
      project.refuse = ({ call, body }) => call === 'accounts' && body.email === emails[1] && WEAK_PASSWORD;

      const result = await runService(brandConfig({ admins: emails.map((email) => ({ email, account: true, marketing: true })) }), { project });

      const [first, refused, third] = await Promise.all(emails.map((email, index) => project.signIn(email, passwords[index])));
      assert.strictEqual(refused, null);
      assert.ok(first && third, 'the other two accounts are there');
      assert.deepStrictEqual([...new Set(project.writes().filter((path) => path.startsWith('users/')))], [`users/${first}`, `users/${third}`]);
      assert.deepStrictEqual([await project.read(`users/${first}`), await project.read(`users/${third}`)], [NEW_ADMIN, NEW_ADMIN]);
      assert.deepStrictEqual(backend.requests.map(calledAs), [[first, first], [third, third]]);
      assert.deepStrictEqual(backend.calls, [SIGNUP, SIGNUP]);

      const calls = project.calls.map(({ call }) => call);
      assert.ok(calls.indexOf('runQuery') > calls.lastIndexOf('PATCH'), calls.join(' '));

      assertRefusedAlone(result, 'users', /PASSWORD_DOES_NOT_MEET_REQUIREMENTS/);
      const failures = wordsOf(result, 'failed');
      assert.strictEqual(failures.length, 1);
      assert.ok(failures[0].includes(emails[1]), failures[0]);

      const told = [...lines, JSON.stringify(result)].join('\n');
      assert.deepStrictEqual(passwords.filter((password) => told.includes(password)), []);
    });

    for (const [what, refusal, reason] of [
      ['refused', DENIED, /Missing or insufficient permissions/],
      ['answered with 404, as for a project with no database,', NO_DATABASE, /does not exist/],
    ]) {
      test(`account: the role of a new account ${what} fails the step and leaves its signup uncalled`, async (t) => {
        const { project, backend } = await stage(t, { password: null, doc: null });
        project.refuse = ({ write, path }) => write && path.startsWith('users/') && refusal;

        const result = await runService(brandConfig(), { project });

        assert.ok(await project.signIn(EMAIL, PASSWORD), 'the account is there');
        assert.deepStrictEqual(backend.calls, []);
        assertRefusedAlone(result, 'users', reason);
      });
    }

    test('account: the document of an account just made is not read, so no failed read loses its role or its signup', async (t) => {
      const { project, backend } = await stage(t, { password: null, doc: null });
      project.refuse = ({ call, path }) => call === 'GET' && path.startsWith('users/') && UNAVAILABLE;

      const result = await runService(brandConfig(), { project });

      assert.strictEqual(result.status, 'success');
      assert.deepStrictEqual(await project.read(`users/${await project.signIn(EMAIL, PASSWORD)}`), NEW_ADMIN);
      assert.deepStrictEqual(backend.calls, [SIGNUP]);
    });

    // ─── The check of a password ─────────────────────────────────────────────────
    test('account: a password check that gets no answer stops the step, and the password is not written', async (t) => {
      const { project } = await stage(t, { password: DRIFTED });
      project.refuse = ({ call }) => { if (call === CHECK) throw new TypeError('fetch failed'); };

      const result = await runService(brandConfig(), { project });

      assert.strictEqual(result.status, 'error');
      assert.ok(!result.goOn, 'a read that failed, so the run stops there');
      assert.deepStrictEqual(project.writes(), []);
      assert.strictEqual(await project.signIn(EMAIL, DRIFTED), UID);
    });

    test('account: a password check Google refuses for another reason is a warning with its words, the password is not written, and the step goes on', async (t) => {
      const { project, backend } = await stage(t, { password: DRIFTED, doc: {} });
      project.refuse = ({ call }) => call === CHECK && WEBSITE_KEY;

      const result = await runService(brandConfig(), { project });

      assert.strictEqual(result.status, 'warned');
      assert.match(result.warned[0].reason, /Requests from referer <empty> are blocked/);
      assert.deepStrictEqual(project.writes(), [USER_PATH], 'the role, and no password');
      assert.strictEqual(await project.signIn(EMAIL, DRIFTED), UID);
      assert.deepStrictEqual(backend.calls, [CONTACT]);
      assert.ok(project.reads().includes('runQuery'), 'the look for admins ran');
    });

    test('account: with no Firebase key a line says the password was not checked, and it is not written', async (t) => {
      const { project } = await stage(t, { password: DRIFTED });
      const lines = captureConsole(t, ['log', 'warn', 'error']);

      const result = await runService(brandConfig({ cloud: { shared: false } }), { project });

      assert.notStrictEqual(result.status, 'error');
      const told = lines.map(stripVTControlCharacters).filter((line) => /password/i.test(line) && /not checked/i.test(line));
      assert.strictEqual(told.length, 1, lines.join('\n'));
      assert.deepStrictEqual(project.writes(), []);
      assert.strictEqual(await project.signIn(EMAIL, DRIFTED), UID);
    });

    test('account: a password Google calls wrong without saying whether the address exists is written', async (t) => {
      const { project } = await stage(t, { password: DRIFTED });
      project.refuse = ({ call }) => call === CHECK && WRONG_LOGIN;

      const result = await runService(brandConfig(), { project });

      assert.strictEqual(result.status, 'success');
      assert.strictEqual(await project.signIn(EMAIL, PASSWORD), UID);
    });

    // Signup is called for an account just made, marketing on every run: only the first is lost
    for (const [what, staged, url, lost] of [
      ['signup', { password: null, doc: null, signup: 503 }, SIGNUP, true],
      ['marketing', { contact: 503 }, CONTACT, false],
    ]) {
      test(`account: a refused ${what} call fails the step, and ${lost ? 'says that no later run repeats it' : 'is not said to be lost'}`, async (t) => {
        const { project, backend } = await stage(t, staged);
        const lines = captureConsole(t, ['log', 'warn', 'error']);

        const result = await runService(brandConfig(), { project });

        assert.deepStrictEqual(backend.calls, [url]);
        assertRefusedAlone(result, 'users', /503/);
        assert.strictEqual(/no later run/i.test(stripVTControlCharacters(lines.join('\n'))), lost);
      });
    }

    test('account: {domain} templates resolve in admin emails, tolerant of spaces', async (t) => {
      const { project, backend } = await stage(t);
      const config = brandConfig({
        admins: [{ email: 'support@{ domain }', account: true, marketing: true }],
      });
      await runService(config, { project });

      assert.deepStrictEqual(backend.requests.map(calledAs), [[UID, UID]], 'the account at the resolved address was the one found');
      assert.deepStrictEqual(project.writes(), []);
    });

    test('account: admin set but wrong plan patches only the subscription leaf paths', async (t) => {
      const { project } = await stage(t, {
        doc: { roles: { admin: true, betaTester: true }, subscription: { product: { id: 'basic', name: 'Basic' }, trial: { days: 14 } } },
      });

      const result = await runService(brandConfig(), { project });

      assert.strictEqual(result.status, 'success');
      assert.deepStrictEqual(await project.read(USER_PATH), {
        roles: { admin: true, betaTester: true },
        subscription: { product: { id: 'pro', name: 'Pro' }, status: 'active', trial: { days: 14 } },
      });
    });

    test('account: no payment products manages only the role: no write when converged', async (t) => {
      const { project } = await stage(t, { doc: { roles: { admin: true } } });

      const result = await runService(brandConfig({ products: [] }), { project });

      assert.strictEqual(result.status, 'success');
      assert.deepStrictEqual(project.writes(), []);
    });

    // ─── Marketing-only entries ──────────────────────────────────────────────────
    test('account: a marketing-only entry syncs when the auth user exists', async (t) => {
      const { project, backend } = await stage(t, { doc: null });

      const result = await runService(brandConfig({ admins: [{ email: EMAIL, marketing: true }] }), { project });

      assert.strictEqual(result.status, 'success');
      assert.deepStrictEqual(backend.calls, [CONTACT]);
      assert.deepStrictEqual(calledAs(backend.requests[0]), [UID, UID]);
      assert.deepStrictEqual(project.writes(), []);
    });

    test('account: a marketing-only entry with no auth user is skipped quietly', async (t) => {
      const { project, backend } = await stage(t, { password: null, doc: null });

      const result = await runService(brandConfig({ admins: [{ email: EMAIL, marketing: true }] }), { project });

      assert.strictEqual(result.status, 'success');
      assert.deepStrictEqual(backend.calls, []);
      assert.deepStrictEqual(project.writes(), []);
    });

    // ─── Admin audit ─────────────────────────────────────────────────────────────
    test('account: an unauthorized admin fails the service with its email and uid', async (t) => {
      const { project } = await stage(t);
      await project.addUser({ uid: 'uid-evil', email: 'evil@example.com', password: DRIFTED });
      await project.seed('users/uid-evil', { roles: { admin: true } });

      const result = await runService(brandConfig(), { project });

      assert.strictEqual(result.status, 'error');
      assert.match(result.error, /Unauthorized admin accounts found: evil@example\.com \(uid-evil\)$/);
    });

    test('account: an unauthorized admin beside a refused change still fails the service and stops the run', async (t) => {
      const { project } = await stage(t, { contact: 503 });
      await project.addUser({ uid: 'uid-evil', email: 'evil@example.com', password: DRIFTED });
      await project.seed('users/uid-evil', { roles: { admin: true } });

      const result = await runService(brandConfig(), { project });

      assert.strictEqual(result.status, 'error');
      assert.match(result.error, /Unauthorized admin accounts found: evil@example\.com \(uid-evil\)/);
      assert.ok(!result.goOn, 'a refused change alone would let the run go on');
    });

    test('account: an admin doc with no auth record is unauthorized', async (t) => {
      const { project } = await stage(t);
      await project.seed('users/uid-ghost', { roles: { admin: true } });

      const result = await runService(brandConfig(), { project });

      assert.strictEqual(result.status, 'error');
      assert.match(result.error, /uid-ghost/);
    });

    // ─── Dry run ─────────────────────────────────────────────────────────────────
    test('account: dry run plans a missing account without touching anything, each change one "would" line and one planned entry', async (t) => {
      const { project, backend } = await stage(t, { password: null, doc: null });
      const lines = captureConsole(t);

      const result = await runService(brandConfig(), { project, options: { dryRun: true } });

      assert.strictEqual(result.status, 'success');
      assert.deepStrictEqual(project.writes(), []);
      assert.strictEqual(await project.signIn(EMAIL, PASSWORD), null);
      assert.deepStrictEqual(backend.calls, []);
      assert.deepStrictEqual([...new Set(ended(result))], ['planned']);
      assert.deepStrictEqual(unsaid(result, lines), []);
      assert.ok(project.reads().includes('runQuery'), 'the audit is read-only and still runs');
    });

    test('account: dry run plans password + admin + marketing on a drifted account, zero mutations', async (t) => {
      const { project, backend } = await stage(t, { password: DRIFTED, doc: {} });
      const lines = captureConsole(t);

      const result = await runService(brandConfig(), { project, options: { dryRun: true } });

      assert.strictEqual(result.status, 'success');
      assert.deepStrictEqual(project.writes(), []);
      assert.strictEqual(await project.signIn(EMAIL, DRIFTED), UID, 'the account keeps its password');
      assert.deepStrictEqual(backend.calls, []);
      assert.deepStrictEqual(ended(result), ['planned', 'planned', 'planned']);
      assert.deepStrictEqual(unsaid(result, lines), []);
    });

    test('account: dry run without a seed plans passwords and never writes .env', async (t) => {
      const root = stageBrand();
      const { project } = await stage(t);

      const result = await runService(brandConfig(), { root, project, seed: null, options: { dryRun: true } });

      assert.strictEqual(result.status, 'success');
      assert.strictEqual(jetpack.exists(join(root, '.env')), false);
      assert.deepStrictEqual(project.writes(), []);
      assert.deepStrictEqual([...new Set(ended(result))], ['planned']);
    });
  });
});
