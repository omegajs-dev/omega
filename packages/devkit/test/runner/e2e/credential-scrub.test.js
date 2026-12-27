/**
 * Unit pins for the credential scrub: what a scrubbed child env keeps, what
 * it strips, and where it points every stored login (each CLI's config home,
 * and Google's application default credentials) so none is in reach.
 */
const assert = require('node:assert/strict');
const { describe, test, mkTmp, runOk } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { scrubCredentialEnv } = require('../../../src/test/credential-scrub.js');
const { isInside } = require('../../../src/typed-path.js');

const ONBOARD_SEAMS = path.join(__dirname, '..', '..', '..', '..', 'manager', 'test', 'lib', 'onboard-seams.js');
const ADC_FILE = 'application_default_credentials.json';

// The variable that names the folder each program keeps its sign-in in: gh, firebase and gcloud
const SIGN_IN_STORES = ['GH_CONFIG_DIR', 'XDG_CONFIG_HOME', 'CLOUDSDK_CONFIG'];

describe('credential-scrub', () => {
  test('scrubCredentialEnv drops credential-shaped vars, keeps operating env, adds the stored-login redirects', () => {
    const homeRoot = path.join(path.sep, 'tmp', 'x');
    const scrubbed = scrubCredentialEnv({
      PATH: '/usr/bin',
      HOME: '/Users/someone',
      NODE_ENV: 'test',
      npm_config_cache: '/tmp/npm',
      OMEGA_MONOREPO: '/repo',
      OMEGA_NON_INTERACTIVE: '1',
      // Every one of these must go: the runtime legs prove themselves credless
      GOOGLE_CLIENT_ID: 'x',
      GOOGLE_CLIENT_SECRET: 'x',
      CLOUDFLARE_TOKEN: 'x',
      GH_TOKEN: 'x',
      GITHUB_TOKEN: 'x',
      SENDGRID_API_KEY: 'x',
      APPLE_API_KEY: 'x',
      STRIPE_SECRET_KEY: 'x',
      OMEGA_ADMIN_KEY: 'x',
      SENTRY_AUTH_TOKEN: 'x',
      DB_PASSWORD: 'x',
      SLAPFORM_SERVICE_ACCOUNT: '/Users/someone/keys/slapform.json',
    }, homeRoot);

    assert.deepStrictEqual(Object.keys(scrubbed).sort(), [
      'CLOUDSDK_CONFIG', 'GH_CONFIG_DIR', 'GOOGLE_APPLICATION_CREDENTIALS', 'HOME', 'NODE_ENV',
      'OMEGA_MONOREPO', 'OMEGA_NON_INTERACTIVE', 'PATH', 'XDG_CONFIG_HOME', 'npm_config_cache',
    ]);
    assert.strictEqual(scrubbed.PATH, '/usr/bin');
    assert.strictEqual(scrubbed.HOME, '/Users/someone');
  });

  test('gh, firebase and gcloud each look for a sign-in in an empty folder of their own under the home root, wherever the machine keeps its own', () => {
    const homeRoot = mkTmp('credential-scrub-');
    const scrubbed = scrubCredentialEnv(Object.fromEntries(SIGN_IN_STORES.map((store) => [store, '/Users/someone/.config'])), homeRoot);
    const folders = SIGN_IN_STORES.map((store) => scrubbed[store]);

    assert.strictEqual(new Set(folders).size, SIGN_IN_STORES.length, folders.join(', '));
    for (const folder of folders) {
      assert.ok(isInside(homeRoot, folder), folder);
      assert.deepStrictEqual(fs.existsSync(folder) ? fs.readdirSync(folder) : [], [], folder);
    }
  });

  test('scrubCredentialEnv replaces an incoming GOOGLE_APPLICATION_CREDENTIALS with a path in gcloud\'s folder that no file sits at', () => {
    const scrubbed = scrubCredentialEnv({ GOOGLE_APPLICATION_CREDENTIALS: '/Users/someone/adc.json' }, mkTmp('credential-scrub-'));

    assert.strictEqual(scrubbed.GOOGLE_APPLICATION_CREDENTIALS, path.join(scrubbed.CLOUDSDK_CONFIG, ADC_FILE));
    assert.strictEqual(fs.existsSync(scrubbed.GOOGLE_APPLICATION_CREDENTIALS), false);
  });

  test('scrubCredentialEnv with no home root throws', () => {
    assert.throws(() => scrubCredentialEnv({ PATH: '/usr/bin', GH_TOKEN: 'x' }), { message: /scrubCredentialEnv needs a home root/ });
  });

  test('the onboard seams leave the process env pointed at a throwaway root for every stored login', () => {
    // A child loads the seams, so their env edits never touch this process
    const script = [
      `require(${JSON.stringify(ONBOARD_SEAMS)});`,
      `const keys = ${JSON.stringify([...SIGN_IN_STORES, 'GOOGLE_APPLICATION_CREDENTIALS'])};`,
      'process.stdout.write(JSON.stringify(Object.fromEntries(keys.map((key) => [key, process.env[key]]))));',
    ].join('\n');
    const stdout = runOk(process.execPath, ['-e', script]);
    const env = JSON.parse(stdout.slice(stdout.indexOf('{')));

    // Throwaway: inside the temp dir, never the machine's own home
    const tmp = [os.tmpdir(), fs.realpathSync(os.tmpdir())];
    for (const store of SIGN_IN_STORES) {
      assert.strictEqual(typeof env[store], 'string', `${store} is set`);
      assert.ok(tmp.some((dir) => isInside(dir, env[store])), `${store}: ${env[store]} sits under the temp dir`);
    }
    assert.strictEqual(env.GOOGLE_APPLICATION_CREDENTIALS, path.join(env.CLOUDSDK_CONFIG, ADC_FILE));
  });
});
