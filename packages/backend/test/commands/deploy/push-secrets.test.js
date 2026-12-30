/**
 * Test: the backend's secrets PRECHECK STEP, which makes a CI deploy possible.
 * The deploy runs on a RUNNER, which has neither the brand's `.env` nor the
 * service-account key, so both travel as repo secrets: the composed target env
 * over the shared publisher, and the key FILE as OMEGA_SERVICE_ACCOUNT_JSON over
 * the extra-secrets seam. This suite pins backend's half (the service-account
 * chain and the step list); the transport and the seam table are pinned in
 * @omega.js/devkit's target-secrets suite. Offline: a temp brand, an injected
 * `gh`, and a real `git init` with a real `origin` in that temp dir.
 *
 * Run (from packages/backend): npm test -- test/commands/deploy/push-secrets.test.js
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const jetpack = require('fs-jetpack');

const { collectTargetSecrets, publishTargetSecrets } = require('../../../dist/vendor/devkit/target-secrets.js');
const { serviceAccountSecret } = require('../../../dist/vendor/devkit/target-seams.js');
const { deployPrecheck } = require('../../../dist/cli/utils/deploy-precheck.js');
const { CI_FLAGS } = require('../../../dist/vendor/devkit/ci.js');
const { NO_REGISTRY } = require('../../../dist/vendor/devkit/test/loopback-registry.js');
const { recordTools, INSTALL_TOOLS, NO_RECORDED_TOOLS } = require('../../../dist/vendor/devkit/test/recorded-tools.js');
const assert = require('node:assert/strict');
const { describe, test, mkTmp } = require('@omega.js/backend/test');

const quiet = { log() {}, warn() {}, error() {} };

/**
 * The schema-required backend keys as a `.env` fragment. A publish refuses when
 * a required key resolves empty,
 * so any fixture that PUBLISHES carries them. Placeholders, never real values.
 */
const REQUIRED_ENV = 'OMEGA_WEBHOOK_KEY="fixture-webhook"\n'
  + 'OMEGA_NAMESPACE="0f9d7a4e-0000-4000-8000-000000000000"\n'
  + 'UNSUBSCRIBE_HMAC_KEY="fixture-unsubscribe-hmac"\n';

/**
 * recordTools' stand-in tools on a laptop's env, whatever runs this suite: a runner publishes nothing.
 * `answers` is what that `gh` answers. The runner's own first step, the look for a newer omega, finds no registry.
 */
function laptopTools(answers = {}) {
  // It reads the value it is sent, or a sender still writing would fail. The first answer that fits is given
  const gh = { ...answers, 'secret set': { stdin: true } };
  const { env, ran } = recordTools({ firebase: {}, gcloud: {}, gh, ...INSTALL_TOOLS });

  for (const flag of CI_FLAGS) delete env[flag];
  return { env: { ...env, ...NO_REGISTRY }, ran };
}

/** A brand root (config/omega.json5) with a targets/backend target under it. */
function seedBrand({ brandEnv, owner } = {}) {
  const root = fs.realpathSync(mkTmp('omega-backend-secrets-'));
  const targetDir = path.join(root, 'targets', 'backend');

  jetpack.write(path.join(root, 'config', 'omega.json5'), JSON.stringify({
    brand: { id: 'fixture', name: 'Fixture Brand', url: 'https://fixture.test' },
    ...(owner ? { repo: { provider: 'github', owner } } : {}),
    targets: { backend: { type: 'backend' } },
  }));
  if (brandEnv !== undefined) jetpack.write(path.join(root, '.env'), brandEnv);
  jetpack.dir(targetDir);

  return { root, targetDir };
}

/**
 * Make the target a real checkout of the brand's own SOURCE repo. The fixture
 * carries no package.json, so the brand root the origin gate reads is the target
 * dir itself: the checkout goes THERE, with the origin the config derives.
 */
function checkOut(targetDir) {
  execFileSync('git', ['-C', targetDir, 'init', '-q']);
  execFileSync('git', ['-C', targetDir, 'remote', 'add', 'origin', 'git@github.com:acme/fixture-omega.git']);
}

/** Publish from a real checkout, `gh` injected, returning the recorded `gh` calls. */
function publish(targetDir, gh) {
  checkOut(targetDir);

  return publishTargetSecrets({
    targetDir,
    target: 'backend',
    logger: quiet,
    // Nothing exported but the scratch home: the publish loads the config, which records the brand there.
    env: { OMEGA_HOME: process.env.OMEGA_HOME },
    execFn: (file, args, options) => { gh.push({ file, args, input: (options || {}).input }); return ''; },
  });
}

describe('backend secrets: the composed env plus the service-account FILE', () => {
  test('the-service-account-file-travels-as-its-own-secret', async () => {
    const { root, targetDir } = seedBrand({
      owner: 'acme',
      brandEnv: `OMEGA_ADMIN_KEY="brand-admin"\nOMEGA_LICENSE_KEY="omg_live_brand"\n${REQUIRED_ENV}`,
    });
    // The key's ONE home in a brand monorepo: the firebase manage service
    // mints it there, and Google shows a key once.
    const key = JSON.stringify({ type: 'service_account', project_id: 'fixture-live' });
    jetpack.write(path.join(root, '.omega', 'secrets', 'service-account.json'), key);

    const gh = [];
    try {
      const result = publish(targetDir, gh);

      assert.ok(result.published.includes('OMEGA_SERVICE_ACCOUNT_JSON'), 'the runner cannot authenticate without it');
      assert.ok(result.published.includes('OMEGA_ADMIN_KEY'), 'the runtime keys ride too, so the workflow can write the .env');
      assert.ok(result.published.includes('OMEGA_LICENSE_KEY'), 'and the license key, so the runner resolves a verdict instead of keyless');

      // The CONTENTS travel, never this laptop's path to the file, and
      // every value goes on stdin rather than argv.
      const sent = gh.find((call) => call.args.includes('OMEGA_SERVICE_ACCOUNT_JSON'));
      assert.strictEqual(sent.input, key, 'the key file is published verbatim');
      assert.deepStrictEqual(sent.args, ['secret', 'set', 'OMEGA_SERVICE_ACCOUNT_JSON', '--repo', 'acme/fixture-omega']);
      assert.strictEqual(gh.every((call) => call.file === 'gh'), true, 'one transport: the gh CLI');
      assert.deepStrictEqual(gh.slice(0, 2).map((call) => call.args), [['--version'], ['api', 'user']], 'an unusable gh fails before anything is sent');
    } finally {
      jetpack.remove(root);
    }
  });

  test('the-websites-cloudflare-token-is-not-one-of-the-secrets-a-backend-sends', async () => {
    const { targetDir } = seedBrand({
      owner: 'acme',
      brandEnv: `CLOUDFLARE_TOKEN="cf-token"\nOMEGA_ADMIN_KEY="brand-admin"\n${REQUIRED_ENV}`,
    });
    const gh = [];

    publish(targetDir, gh);

    const sent = gh.filter((call) => call.args[0] === 'secret').map((call) => call.args[2]);
    assert.deepStrictEqual(sent.sort(), ['OMEGA_ADMIN_KEY', 'OMEGA_NAMESPACE', 'OMEGA_WEBHOOK_KEY', 'UNSUBSCRIBE_HMAC_KEY']);
  });

  test('the-composed-brand-env-plus-the-key-file-is-the-published-set', async () => {
    const { root, targetDir } = seedBrand({
      owner: 'acme',
      brandEnv: 'OMEGA_ADMIN_KEY="brand-admin"\nOMEGA_LICENSE_KEY="omg_live_brand"\nGOOGLE_ANALYTICS_SECRET_BACKEND="backend-stream"\n',
    });
    jetpack.write(path.join(root, '.omega', 'secrets', 'service-account.json'), '{"type":"service_account"}');

    try {
      const secrets = {
        ...collectTargetSecrets({ targetDir, target: 'backend' }),
        ...serviceAccountSecret(targetDir),
      };

      assert.strictEqual(secrets.OMEGA_ADMIN_KEY, 'brand-admin', 'the brand-root .env supplies the target');
      assert.strictEqual(secrets.OMEGA_LICENSE_KEY, 'omg_live_brand');
      assert.strictEqual(secrets.GOOGLE_ANALYTICS_SECRET_BACKEND, 'backend-stream', 'under the name the workflow writes into the runner\'s .env');
      assert.strictEqual(secrets.OMEGA_SERVICE_ACCOUNT_JSON, '{"type":"service_account"}', 'the key FILE rides as one more secret');
    } finally {
      jetpack.remove(root);
    }
  });

  test('a-standalone-target-root-key-is-the-first-stop-of-the-chain', async () => {
    const { root, targetDir } = seedBrand({ owner: 'acme', brandEnv: 'OMEGA_ADMIN_KEY="brand-admin"\n' });
    jetpack.write(path.join(root, '.omega', 'secrets', 'service-account.json'), '{"type":"service_account","project_id":"brand"}');
    jetpack.write(path.join(targetDir, 'service-account.json'), '{"type":"service_account","project_id":"target"}');

    try {
      assert.deepStrictEqual(serviceAccountSecret(targetDir), { OMEGA_SERVICE_ACCOUNT_JSON: '{"type":"service_account","project_id":"target"}' }, 'the target root owns its copy when it has one, the same chain the stage reads');
    } finally {
      jetpack.remove(root);
    }
  });

  // A brand that has not minted one yet deploys from a runner that cannot
  // authenticate, and the MISSING secret is what says so. Publishing an
  // empty one would look like a credential and fail at `firebase deploy`.
  test('no-minted-key-publishes-no-key-secret', async () => {
    const { root, targetDir } = seedBrand({ owner: 'acme', brandEnv: `OMEGA_ADMIN_KEY="brand-admin"\n${REQUIRED_ENV}` });

    const gh = [];
    try {
      assert.deepStrictEqual(serviceAccountSecret(targetDir), {}, 'no file, no key');

      const result = publish(targetDir, gh);
      assert.strictEqual(result.published.includes('OMEGA_SERVICE_ACCOUNT_JSON'), false, 'nothing invents a credential');
      assert.ok(result.published.includes('OMEGA_ADMIN_KEY'), 'the rest of the set still publishes');
    } finally {
      jetpack.remove(root);
    }
  });

  // The same opt-out name web, desktop and the extension honor, and on
  // backend it skips the precheck too.
  test('no-secrets-skips-the-whole-precheck', { skip: NO_RECORDED_TOOLS }, async () => {
    const { root, targetDir } = seedBrand({ owner: 'acme', brandEnv: `OMEGA_ADMIN_KEY="brand-admin"\n${REQUIRED_ENV}` });
    checkOut(targetDir);
    const { env, ran } = laptopTools();

    try {
      const skipped = await deployPrecheck({ projectDir: targetDir, options: { secrets: false }, logger: quiet, env });

      assert.deepStrictEqual(skipped, { skipped: 'opt-out' });
      assert.deepStrictEqual(ran(), [], 'no step runs, so a deploy needs no gh auth at all');

      const withSecrets = await deployPrecheck({ projectDir: targetDir, options: {}, logger: quiet, env });

      assert.deepStrictEqual(withSecrets.ran.slice(-3), ['verify-deploy-roles', 'push-secrets', 'stale-secrets'], 'the default runs all, the cheap read before the publish and the look for old keys behind it');
      assert.ok(ran().includes('gh secret set OMEGA_ADMIN_KEY --repo acme/fixture-omega'), `and publishes, got: ${ran().join(' | ')}`);
    } finally {
      jetpack.remove(root);
    }
  });

  // FATAL on all four frameworks: the runner deploys with what this step
  // sends, so a refused or half publish stops the deploy.
  test('one-refused-secret-stops-the-deploy-naming-the-key-and-ghs-reason', { skip: NO_RECORDED_TOOLS }, async () => {
    const { root, targetDir } = seedBrand({ owner: 'acme', brandEnv: `OMEGA_ADMIN_KEY="brand-admin"\n${REQUIRED_ENV}` });
    checkOut(targetDir);
    const { env } = laptopTools({ 'secret set OMEGA_ADMIN_KEY': { stdin: true, status: 1, stderr: 'HTTP 403: no access' } });

    try {
      await assert.rejects(deployPrecheck({ projectDir: targetDir, options: {}, logger: quiet, env }), { message: 'push-secrets failed during the deploy precheck: OMEGA_ADMIN_KEY: HTTP 403: no access' });
    } finally {
      jetpack.remove(root);
    }
  });

  test('a-refused-publish-stops-the-deploy', { skip: NO_RECORDED_TOOLS }, async () => {
    const { root, targetDir } = seedBrand({ owner: 'acme', brandEnv: 'OMEGA_ADMIN_KEY="brand-admin"\n' });
    checkOut(targetDir);
    const { env, ran } = laptopTools();

    try {
      await assert.rejects(deployPrecheck({ projectDir: targetDir, options: {}, logger: quiet, env }), { message: /push-secrets failed during the deploy precheck: .*secret\(s\) this brand's config requires are empty/ });
      assert.deepStrictEqual(ran().filter((command) => command.startsWith('gh ')), [], 'and nothing was sent');
    } finally {
      jetpack.remove(root);
    }
  });
});
