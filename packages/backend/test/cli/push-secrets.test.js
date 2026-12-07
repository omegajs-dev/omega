/**
 * Test: the backend's secrets PRECHECK STEP, the one that makes a CI deploy
 * possible at all ([#872](https://github.com/Omega-JS-Stack/omega/issues/872)).
 *
 * Backend had no precheck while its deploy ran from the CLI. It runs on a
 * RUNNER now, and a runner has neither the brand's `.env` nor the
 * service-account key, so both have to travel as repo secrets: the composed
 * target env over the shared publisher, and the key FILE as
 * OMEGA_SERVICE_ACCOUNT_JSON over the extra-secrets seam, because a file has no
 * `.env` line to compose from.
 *
 * There is no backend BIND any more
 * ([#891](https://github.com/Omega-JS-Stack/omega/issues/891)): the four
 * framework bind files are one seam TABLE inside the shared publisher, so what
 * this suite pins is backend's half, the service-account chain and the step
 * list. The transport, the loud skips, the declared-repo guard and the seam
 * table itself are pinned once in @omega.js/devkit's target-secrets suite.
 *
 * Offline by construction: the brand is a temp dir, the `gh` boundary is
 * injected, and the checkout is a real `git init` with a real `origin` in that
 * temp dir (the origin gate reads it, #934), so the real send shape is proven
 * without a remote, a credential or a network.
 *
 * Run: npx omega test backend:cli/push-secrets
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const jetpack = require('fs-jetpack');

const { collectTargetSecrets, publishTargetSecrets } = require('../../dist/vendor/devkit/target-secrets.js');
const { serviceAccountSecret } = require('../../dist/vendor/devkit/target-seams.js');
const { deployPrecheck, STEPS } = require('../../dist/cli/utils/deploy-precheck.js');
const { withScratchHome } = require('../helpers/_scratch-home.js');
const defineCases = require('../../dist/vendor/devkit/test/define-cases.js');

const quiet = { log() {}, warn() {}, error() {} };

/**
 * The schema-required backend keys as a `.env` fragment. A publish refuses when
 * a required key resolves empty ([#891](https://github.com/Omega-JS-Stack/omega/issues/891)),
 * so any fixture that PUBLISHES carries them. Placeholders, never real values.
 */
const REQUIRED_ENV = 'OMEGA_WEBHOOK_KEY="fixture-webhook"\n'
  + 'OMEGA_NAMESPACE="0f9d7a4e-0000-4000-8000-000000000000"\n'
  + 'UNSUBSCRIBE_HMAC_KEY="fixture-unsubscribe-hmac"\n';

/** A brand root (config/omega.json5) with a targets/backend target under it. */
function seedBrand({ brandEnv, owner } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'omega-backend-secrets-')));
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
 * Publish from a real checkout of the brand's own SOURCE repo, `gh` injected,
 * returning the recorded `gh` calls. The fixture carries no package.json, so
 * the brand root the origin gate reads (#934) is the target dir itself: the
 * checkout goes THERE, with the origin the config derives.
 */
function publish(targetDir, gh) {
  execFileSync('git', ['-C', targetDir, 'init', '-q']);
  execFileSync('git', ['-C', targetDir, 'remote', 'add', 'origin', 'git@github.com:acme/fixture-omega.git']);

  return publishTargetSecrets({
    targetDir,
    target: 'backend',
    logger: quiet,
    env: {},
    execFn: (file, args, options) => { gh.push({ file, args, input: (options || {}).input }); return ''; },
  });
}

module.exports = defineCases(withScratchHome({
  description: 'backend secrets (#872): the composed env plus the service-account FILE',
  type: 'group',
  timeout: 30000,

  tests: [
    {
      name: 'the-service-account-file-travels-as-its-own-secret',
      auth: 'none',

      async run({ expect }) {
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

          expect(result.published.includes('OMEGA_SERVICE_ACCOUNT_JSON'), 'the runner cannot authenticate without it').toBeTruthy();
          expect(result.published.includes('OMEGA_ADMIN_KEY'), 'the runtime keys ride too, so the workflow can write the .env').toBeTruthy();
          expect(result.published.includes('OMEGA_LICENSE_KEY'), 'and the license key, so the runner resolves a verdict instead of keyless (#320)').toBeTruthy();

          // The CONTENTS travel, never this laptop's path to the file, and
          // every value goes on stdin rather than argv.
          const sent = gh.find((call) => call.args.includes('OMEGA_SERVICE_ACCOUNT_JSON'));
          expect(sent.input, 'the key file is published verbatim').toBe(key);
          expect(sent.args).toEqual(['secret', 'set', 'OMEGA_SERVICE_ACCOUNT_JSON', '--repo', 'acme/fixture-omega']);
          expect(gh.every((call) => call.file === 'gh'), 'one transport: the gh CLI').toBe(true);
          expect(gh.slice(0, 2).map((call) => call.args), 'an unusable gh fails before anything is sent').toEqual([['--version'], ['api', 'user']]);
        } finally {
          jetpack.remove(root);
        }
      },
    },

    {
      name: 'the-composed-brand-env-plus-the-key-file-is-the-published-set',
      auth: 'none',

      async run({ expect }) {
        const { root, targetDir } = seedBrand({
          owner: 'acme',
          brandEnv: 'OMEGA_ADMIN_KEY="brand-admin"\nOMEGA_LICENSE_KEY="omg_live_brand"\n',
        });
        jetpack.write(path.join(root, '.omega', 'secrets', 'service-account.json'), '{"type":"service_account"}');

        try {
          const secrets = {
            ...collectTargetSecrets({ targetDir, target: 'backend' }),
            ...serviceAccountSecret(targetDir),
          };

          expect(secrets.OMEGA_ADMIN_KEY, 'the brand-root .env supplies the target').toBe('brand-admin');
          expect(secrets.OMEGA_LICENSE_KEY).toBe('omg_live_brand');
          expect(secrets.OMEGA_SERVICE_ACCOUNT_JSON, 'the key FILE rides as one more secret').toBe('{"type":"service_account"}');
        } finally {
          jetpack.remove(root);
        }
      },
    },

    {
      name: 'a-standalone-target-root-key-is-the-first-stop-of-the-chain',
      auth: 'none',

      async run({ expect }) {
        const { root, targetDir } = seedBrand({ owner: 'acme', brandEnv: 'OMEGA_ADMIN_KEY="brand-admin"\n' });
        jetpack.write(path.join(root, '.omega', 'secrets', 'service-account.json'), '{"type":"service_account","project_id":"brand"}');
        jetpack.write(path.join(targetDir, 'service-account.json'), '{"type":"service_account","project_id":"target"}');

        try {
          expect(serviceAccountSecret(targetDir), 'the target root owns its copy when it has one, the same chain the stage reads').toEqual({ OMEGA_SERVICE_ACCOUNT_JSON: '{"type":"service_account","project_id":"target"}' });
        } finally {
          jetpack.remove(root);
        }
      },
    },

    {
      name: 'no-minted-key-publishes-no-key-secret',
      auth: 'none',

      // A brand that has not minted one yet deploys from a runner that cannot
      // authenticate, and the MISSING secret is what says so. Publishing an
      // empty one would look like a credential and fail at `firebase deploy`.
      async run({ expect }) {
        const { root, targetDir } = seedBrand({ owner: 'acme', brandEnv: `OMEGA_ADMIN_KEY="brand-admin"\n${REQUIRED_ENV}` });

        const gh = [];
        try {
          expect(serviceAccountSecret(targetDir), 'no file, no key').toEqual({});

          const result = publish(targetDir, gh);
          expect(result.published.includes('OMEGA_SERVICE_ACCOUNT_JSON'), 'nothing invents a credential').toBe(false);
          expect(result.published.includes('OMEGA_ADMIN_KEY'), 'the rest of the set still publishes').toBeTruthy();
        } finally {
          jetpack.remove(root);
        }
      },
    },

    {
      name: 'no-secrets-skips-the-whole-precheck',
      auth: 'none',

      // The same opt-out name web, desktop and the extension honor. On backend
      // the flag used to be accepted and ignored.
      async run({ expect }) {
        const { root, targetDir } = seedBrand({ owner: 'acme', brandEnv: 'OMEGA_ADMIN_KEY="brand-admin"\n' });
        const ran = [];

        try {
          const skipped = await deployPrecheck({
            projectDir: targetDir,
            options: { secrets: false },
            logger: quiet,
            steps: [{ name: 'push-secrets', run: () => ran.push('push-secrets') }],
          });

          expect(skipped).toEqual({ skipped: 'opt-out' });
          expect(ran, 'no step runs, so a deploy needs no gh auth at all').toEqual([]);

          const withSecrets = await deployPrecheck({
            projectDir: targetDir,
            options: {},
            logger: quiet,
            steps: [{ name: 'push-secrets', run: () => ran.push('push-secrets') }],
          });

          expect(withSecrets, 'and the default still publishes').toEqual({ ran: ['push-secrets'] });
          expect(ran).toEqual(['push-secrets']);

          // The real list, so the bind itself is pinned and not just the runner.
          expect(STEPS.map((step) => step.name)).toEqual(['verify-deploy-roles', 'push-secrets']);
          // FATAL on all four frameworks (#891): the runner deploys with what
          // this step sends, so a refused or half publish stops the deploy.
          expect(STEPS.find((step) => step.name === 'push-secrets').fatal).toBe(true);
        } finally {
          jetpack.remove(root);
        }
      },
    },
  ],
}));
