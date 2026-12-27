const { generateKeyPairSync } = require('node:crypto');
const path = require('node:path');
const BaseTest = require('./base-test');
const jetpack = require('fs-jetpack');
const chalk = require('chalk').default;
const { resolveServiceAccountPath, SERVICE_ACCOUNT_FILE } = require('@omega.js/devkit/service-account');
const { writeJson } = require('@omega.js/devkit/write-json');

/**
 * Build a FAKE service-account.json for an emulator-only demo-* project:
 * shaped like the real thing (firebase-admin's cert() parses it) but with a
 * throwaway locally-generated RSA key — no live credential exists for a
 * project that doesn't exist. Real projects still require the downloaded
 * file.
 */
function buildDemoServiceAccount(projectId) {
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });

  return {
    type: 'service_account',
    project_id: projectId,
    private_key_id: 'demo-local-throwaway',
    private_key: privateKey,
    client_email: `demo@${projectId}.iam.gserviceaccount.com`,
    client_id: '0',
    auth_uri: 'https://accounts.google.com/o/oauth2/auth',
    token_uri: 'https://oauth2.googleapis.com/token',
    auth_provider_x509_cert_url: 'https://www.googleapis.com/oauth2/v1/certs',
    client_x509_cert_url: `https://www.googleapis.com/robot/v1/metadata/x509/demo%40${projectId}.iam.gserviceaccount.com`,
  };
}

class ServiceAccountTest extends BaseTest {
  getName() {
    return `has correct ${SERVICE_ACCOUNT_FILE}`;
  }

  async run() {
    // Source chain (src/dist pillar): target root (standalone) → brand
    // .omega/secrets/ (the firebase manage service mints it there); the
    // stage step carries whichever exists into dist/
    const serviceAccount = jetpack.read(this.resolveSaPath());

    // Make sure the service account exists
    if (!serviceAccount) {
      console.error(chalk.red(`Missing ${SERVICE_ACCOUNT_FILE}`));
      return false;
    }

    return true;
  }

  /** First existing SA in devkit's one lookup; target root as the write default. */
  resolveSaPath() {
    return resolveServiceAccountPath(this.self.firebaseProjectPath)
      || path.join(this.self.firebaseProjectPath, SERVICE_ACCOUNT_FILE);
  }

  async fix() {
    // Emulator-only demo-* projects get an auto-generated fake — the runtime
    // only reads the file on the PRODUCTION branch, but setup and tooling
    // expect it to exist.
    if (this.isDemoProject) {
      const saPath = path.join(this.self.firebaseProjectPath, SERVICE_ACCOUNT_FILE);
      writeJson(saPath, buildDemoServiceAccount(this.self.projectId));
      this.restage();
      console.log(chalk.green(`  ✓ Generated fake ${SERVICE_ACCOUNT_FILE} for demo project ${chalk.bold(this.self.projectId)} (throwaway local key)`));
      return;
    }

    console.log(chalk.red(`There is no automatic fix for this check.`));
    console.log(chalk.red(`Please install a service account --> ${chalk.yellow.red(`${this.self.projectUrl}/settings/serviceaccounts/adminsdk`)}`));
    throw new Error(`Missing or incorrect ${SERVICE_ACCOUNT_FILE}`);
  }
}

module.exports = ServiceAccountTest;
module.exports.buildDemoServiceAccount = buildDemoServiceAccount;
