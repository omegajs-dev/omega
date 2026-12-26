/**
 * A REAL Omega instance, booted fresh (`new Omega()`, never the singleton)
 * against the bundled fixture, for the suites that run with no emulator. The
 * boot is the test-runner boot (`runnerHost: true`: no Firebase init, no
 * function wiring), on an env of its own holding the fixture's required keys,
 * seeded as the test command's `ensureFixtureEnv` seeds them; `bootFull` is the
 * whole one. The process that loads this file runs on a scratch home, so the
 * boot adds no line to the machine's brand list. `_`-prefixed: the runner skips it in discovery.
 */
const crypto = require('node:crypto');
const path = require('node:path');
const jetpack = require('fs-jetpack');
const { baseMissingKeys } = require('./_shared-config.js');
const { Omega } = require('../../dist/omega/index.js');
const { applyEnv, ownEnv, mkTmp } = require('@omega.js/backend/test');

const FIXTURE_DIR = path.join(__dirname, '..', '..', 'dist', 'test', 'fixtures', 'firebase-project');

// The account a full boot's key names
const KEY_ACCOUNT = 'firebase-adminsdk-boot@demo-omega-instance.iam.gserviceaccount.com';

// A local script's env: none of what sends the Firebase init to the managed-runtime branch, and
// development, since a testing process refuses the service account (GCLOUD_PROJECT off keeps console as is).
const LOCAL_SCRIPT_ENV = {
  GOOGLE_APPLICATION_CREDENTIALS: undefined,
  K_SERVICE: undefined,
  FUNCTION_TARGET: undefined,
  FUNCTIONS_EMULATOR: undefined,
  GCLOUD_PROJECT: undefined,
  OMEGA_ENVIRONMENT: 'development',
};

// The emulator's: the Firebase init is the runtime's own and asks for no key
const EMULATOR_ENV = { ...LOCAL_SCRIPT_ENV, FUNCTIONS_EMULATOR: 'true', OMEGA_ENVIRONMENT: 'testing' };

// A process no lane named an environment for is `testing`: a library with no instance asks the process.
applyEnv({ OMEGA_ENVIRONMENT: process.env.OMEGA_ENVIRONMENT || 'testing' });

/**
 * Boot a fresh instance.
 * @param {Omega} [instance] - the instance to initialize (a new one by default).
 * @param {object} [options] - initialize()'s own options, laid over the boot's, and:
 * @param {Object<string, string>} [options.env] - the env the instance runs on (a copy of the process's by default); each required key it lacks is written into it.
 * @returns {Omega} what initialize() returned.
 */
function bootOmega(instance = new Omega(), { env = ownEnv(), ...options } = {}) {
  for (const { key } of baseMissingKeys(env, { target: 'backend', verb: 'start' })) {
    env[key] = `fixture-${key.toLowerCase().replace(/_/g, '-')}`;
  }

  return instance.initialize({ cwd: FIXTURE_DIR, runnerHost: true, env, ...options });
}

/** Write a service account made for one case, naming KEY_ACCOUNT, and answer its path. */
function writeKey() {
  const { privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  const projectId = JSON.parse(process.env.FIREBASE_CONFIG || '{}').projectId || 'demo-omega-instance';
  const file = path.join(mkTmp('omega-full-boot-'), 'service-account.json');
  jetpack.write(file, { project_id: projectId, private_key: privateKey, client_email: KEY_ACCOUNT });

  return file;
}

/**
 * Boot a fresh instance in full: its functions wired, its Firebase init run. With a key it is the
 * boot a local script gets, signed in under an app name of its own, then `testing` like the run, so
 * what its handlers send is captured. Without one it is the emulator's own, which takes the
 * process's default app, so the case comes before the file's first `emulator()`.
 * @param {object} t - the case; its end deletes the app.
 * @param {object} [options] - initialize()'s own options, laid over the boot's, and:
 * @param {boolean} [options.key] - whether there is a service account to read (default true).
 * @returns {Omega} the instance; `omega.options.env` is its env, read live.
 */
function bootFull(t, { key = true, ...options } = {}) {
  const omega = bootOmega(undefined, {
    runnerHost: false,
    ...(key
      ? { serviceAccountPath: writeKey(), uniqueAppName: `omega-full-boot-${crypto.randomUUID()}`, env: ownEnv(LOCAL_SCRIPT_ENV) }
      : { serviceAccountPath: path.join(mkTmp('omega-full-boot-'), 'service-account.json'), env: ownEnv(EMULATOR_ENV) }),
    ...options,
  });
  t.after(() => omega.firebase.app.delete());
  omega.options.env.OMEGA_ENVIRONMENT = 'testing';

  return omega;
}

module.exports = { bootOmega, bootFull, FIXTURE_DIR, KEY_ACCOUNT };
