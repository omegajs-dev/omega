/**
 * The backend test verb's self-test project: the package's own run (`npm test`
 * in @omega.js/backend) against the sandbox brand's backend target, or the
 * bundled fixture wired up to boot. Methods mixed into TestCommand (test.js)
 * with `Object.assign(TestCommand.prototype, ...)`, so they stay on the instance;
 * beside them, the package's two projects: the bundled fixture and the sandbox target.
 */
const path = require('path');
const chalk = require('chalk').default;
const jetpack = require('fs-jetpack');
const { ENV_FILE } = require('@omega.js/devkit/env-file');
const { writeJson } = require('@omega.js/devkit/write-json');
const { SERVICE_ACCOUNT_FILE } = require('@omega.js/devkit/service-account');
const { fixtureScratchHome } = require('@omega.js/devkit/test/scratch-home');
const { linkFixtureDeps } = require('@omega.js/devkit/test/fixture-links');
const { PACKAGE_ROOT, PACKAGE_JSON } = require('../../utils/package-root.js');

// The bundled fixture's test-only admin keys and uuid namespace: the harness's
// own values, never config keys.
const FIXTURE_ENV = {
  OMEGA_ADMIN_KEY: 'fixture-admin-key',
  OMEGA_WEBHOOK_KEY: 'fixture-webhook-key',
  OMEGA_NAMESPACE: '00000000-0000-0000-0000-000000000000',
};

const BUNDLED_FIXTURE = path.resolve(__dirname, '..', '..', 'test', 'fixtures', 'firebase-project');
// The project the package's own suites run against, in the monorepo.
const SANDBOX_TARGET = path.resolve(PACKAGE_ROOT, '..', '..', 'brands', 'sandbox-brand', 'targets', 'backend');

const selfTestMethods = {
  /**
   * Framework self-test detection, with no side effect.
   *
   * When `npx omega test` runs from a directory that is NOT a Firebase project
   * (no firebase.json) AND is the @omega.js/backend package (or OMEGA_TEST_BOOT_PROJECT
   * is set), the run is the package's own, against the sandbox brand's backend
   * target, or the project OMEGA_TEST_BOOT_PROJECT names.
   * @returns {string|null} That project, or null for a consumer run.
   */
  selfTestProject() {
    // Normal consumer run: cwd is already a Firebase project.
    if (jetpack.exists(path.join(this.main.firebaseProjectPath, 'firebase.json'))) {
      return null;
    }

    // Self-test if OMEGA_TEST_BOOT_PROJECT is set, or cwd is the @omega.js/backend package.
    let isSelfTest = !!this.env.OMEGA_TEST_BOOT_PROJECT;
    if (!isSelfTest) {
      try {
        isSelfTest = require(path.join(process.cwd(), 'package.json')).name === PACKAGE_JSON.name;
      } catch (_) { /* no package.json: not a self-test */ }
    }
    if (!isSelfTest) {
      return null;
    }

    return this.env.OMEGA_TEST_BOOT_PROJECT
      ? path.resolve(this.env.OMEGA_TEST_BOOT_PROJECT)
      : SANDBOX_TARGET;
  },

  /**
   * Point the package's own run at its project (selfTestProject), on a scratch
   * home when that is the bundled fixture or the sandbox target. The bundled
   * fixture, named so, is wired up first (wireBundledFixture).
   * @param {string} project - The project the package's suites run against.
   * @returns {() => void} The undo of what the wiring linked, run once the run ends.
   */
  setupSelfTest(project) {
    const self = this.main;

    fixtureScratchHome(project, [BUNDLED_FIXTURE, SANDBOX_TARGET], { env: this.env });

    this.env.OMEGA_TEST_BOOT_PROJECT = project;
    self.firebaseProjectPath = project;
    this.log(chalk.cyan(`  Self-test: the package's suites against ${project}`));

    return project === BUNDLED_FIXTURE ? this.wireBundledFixture(project) : () => {};
  },

  /**
   * Make the bundled fixture bootable: its test-only keys, a throwaway service
   * account and `.env`, its rules source, and the local framework + firebase
   * deps linked in where its require climb cannot reach them.
   * @param {string} fixture - The bundled fixture's root.
   * @returns {() => void} The undo of the dep links.
   */
  wireBundledFixture(fixture) {
    // The test HTTP client and the emulated functions (which inherit this
    // command's env) share the fixture's test-only keys; a shell value wins.
    for (const [name, value] of Object.entries(FIXTURE_ENV)) this.env[name] = this.env[name] || value;

    // Anonymous HMAC unsubscribe tests sign links with this shared secret; the
    // emulated functions inherit it from this command's env, as the webhook key
    // above. A test-only value: production sets its own env var.
    this.env.UNSUBSCRIBE_HMAC_KEY = this.env.UNSUBSCRIBE_HMAC_KEY || '_test-unsubscribe-hmac-key';

    this.ensureFixtureServiceAccount(fixture);
    this.ensureFixtureEnv(fixture);
    this.ensureFixtureRules(fixture);
    return this.linkFixtureDeps(fixture);
  },

  /**
   * Write a throwaway service-account.json into the fixture so firebase-admin's
   * `cert()` can parse it. @omega.js/backend's manager uses the cert path when
   * GOOGLE_APPLICATION_CREDENTIALS is unset (as in the functions emulator). The
   * key is a freshly-generated RSA key: emulator-only, it never authenticates
   * against Google (the project is a `demo-` project), so it is generated at
   * runtime and gitignored, never committed. Written to the TARGET ROOT (the
   * authored home under the src/dist pillar), and only when it is missing: a new
   * key would change the staged tree another run's backend runs from.
   */
  ensureFixtureServiceAccount(fixture) {
    const crypto = require('crypto');
    const saPath = path.join(fixture, SERVICE_ACCOUNT_FILE);
    if (jetpack.exists(saPath)) return;

    const projectId = 'demo-omega-backend';
    const { privateKey } = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' },
    });
    const serviceAccount = {
      type: 'service_account',
      project_id: projectId,
      private_key_id: '0'.repeat(40),
      private_key: privateKey,
      client_email: `fixture@${projectId}.iam.gserviceaccount.com`,
      client_id: '0'.repeat(21),
      auth_uri: 'https://accounts.google.com/o/oauth2/auth',
      token_uri: 'https://oauth2.googleapis.com/token',
      auth_provider_x509_cert_url: 'https://www.googleapis.com/oauth2/v1/certs',
      client_x509_cert_url: `https://www.googleapis.com/robot/v1/metadata/x509/fixture%40${projectId}.iam.gserviceaccount.com`,
    };
    try {
      writeJson(saPath, serviceAccount);
    } catch (e) {
      this.logWarning(`Could not write fixture ${SERVICE_ACCOUNT_FILE}: ${e.message}`);
    }
  },

  /**
   * Seed the fixture's `.env` with every key the env schema marks REQUIRED: the
   * fixture IS a brand's backend to the boot guard, and firebase-tools analyzes
   * function definitions in a child that never sees the values injected above.
   * Values come from the same resolution the injection does, so the server and
   * the test client authenticate with one value; a key the schema marks required
   * later gets an obvious dummy. Existing lines are never touched. Written to the
   * TARGET ROOT; the stage carries it into functions/. Emulator-only values,
   * gitignored like the service account, never committed.
   */
  ensureFixtureEnv(fixture) {
    const { baseMissingKeys, serializeEnv, assertEnvReadsBack, envFileValues } = require('@omega.js/config');
    const envPath = path.join(fixture, ENV_FILE);
    const existing = jetpack.exists(envPath) ? jetpack.read(envPath) : '';
    const present = envFileValues(existing);

    const values = Object.fromEntries(baseMissingKeys(present, { target: 'backend', verb: 'start' })
      .map(({ key }) => [key, this.env[key] || `fixture-${key.toLowerCase().replace(/_/g, '-')}`]));

    if (Object.keys(values).length === 0) {
      return;
    }

    // An empty file gets the header; the whole file is judged by dotenv before the write
    const content = `${existing || '# @omega.js/backend self-test fixture: emulator-only values, seeded per run.\n'}${existing && !existing.endsWith('\n') ? '\n' : ''}${serializeEnv(values)}`;
    assertEnvReadsBack(content, values);
    try {
      jetpack.write(envPath, content);
    } catch (e) {
      this.logWarning(`Could not write fixture .env: ${e.message}`);
    }
  },

  /**
   * Seed the fixture's BRAND rules source, the same seed the scaffold ships to a
   * consumer. The framework half is copied nowhere: the stage compiles it in, so
   * the rules suite exercises the real compiled artifact, exactly what a consumer
   * deploys. Runtime-derived and gitignored like the service account, and never
   * clobbered: a fixture edit survives the run that reads it.
   */
  ensureFixtureRules(fixture) {
    const { ensureBrandRulesSource } = require('../utils/compile-rules');
    ensureBrandRulesSource({ projectDir: fixture });
  },

  /**
   * Link the framework and the firebase deps into the fixture's node_modules
   * where the require climb from the fixture cannot reach them, so the
   * emulator's function workers resolve them from the staged functions/ tree.
   * A fixture inside the package reaches the package's install and gets none.
   * @param {string} fixture - The bundled fixture's root.
   * @returns {() => void} The undo that removes those links after the run.
   */
  linkFixtureDeps(fixture) {
    return linkFixtureDeps({
      project: fixture,
      framework: { name: PACKAGE_JSON.name, root: PACKAGE_ROOT },
      deps: ['firebase-admin', 'firebase-functions'],
      warn: (line) => this.logWarning(`Fixture deps: ${line}`),
    });
  },
};

module.exports = { selfTestMethods, BUNDLED_FIXTURE, SANDBOX_TARGET };
