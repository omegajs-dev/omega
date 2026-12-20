/**
 * Certificates service: Apple signing certificates, bundle IDs and provisioning
 * profiles for brands with a desktop or mobile target.
 *
 * Each signing file is the brand's own, else its company's, and a new one goes to
 * the company tree when there is one (@omega.js/devkit/signing-tree). Never lose a
 * CSR's private key (the issued cert needs it), and never rotate CSC_KEY_PASSWORD
 * (it orphans every .p12). The tree's layout and the env keys:
 * docs/manager/certificates.md.
 */
const { dirname, join } = require('node:path');
const { randomBytes } = require('node:crypto');
const jetpack = require('fs-jetpack');
const chalk = require('chalk').default;
const { openBrowserAndPoll } = require('@omega.js/devkit/flows');
const { signingTree } = require('@omega.js/devkit/signing-tree');
const { authKeyRel } = require('@omega.js/devkit/signing-env');
const { hasTargetOfType } = require('@omega.js/config');
const { SERVICE_SWITCHES } = require('@omega.js/config/env-when');

const { serviceInputSpec } = require('../../config.js');
const { createServiceRunner } = require('../../lib/service-runner.js');
const { requestServiceInput } = require('../../lib/service-input.js');
const { canPrompt } = require('../../lib/run-gates.js');
const { writeEnvValue } = require('../../lib/env-secret.js');
const { createAppleClient } = require('./lib/apple-api.js');
const { importP12Files } = require('./lib/keychain.js');
const { downloadsDir } = require('./lib/manual-walkthrough.js');

const APPSTORE_KEYS_URL = 'https://appstoreconnect.apple.com/access/api';

/**
 * Generate a random CSC_KEY_PASSWORD and persist it to the signing root's .env:
 * the company's when there is one, since shared .p12s need ONE shared password.
 *
 * A .p12 MUST carry a real password, as modern macOS rejects an empty one ("MAC
 * verification failed"), and it has to stay stable for every later run and CI.
 *
 * @param {string} signingRoot - The signing tree's owning root (its .env is the target)
 * @returns {string} - The generated password
 */
function ensureCertPassword(signingRoot) {
  const password = randomBytes(24).toString('base64url');
  writeEnvValue(signingRoot, 'CSC_KEY_PASSWORD', password);
  console.log(`      ${chalk.green('✓')} Generated CSC_KEY_PASSWORD and saved to the signing root's .env`);

  return password;
}

/**
 * Interactive rescue for a missing App Store Connect API key. The .p8
 * downloads ONCE (Apple never re-serves it), so the walkthrough opens the
 * keys page Enter-gated and watches Downloads for a fresh file of the one name
 * APPLE_API_KEY_ID gives it, filing it into the signing tree. Non-interactive
 * runs keep the skip + guidance contract.
 */
async function rescueAuthKey(tree, keyFile, { env }) {
  const download = join(downloadsDir({ env }), keyFile);
  const keyPath = tree.path(keyFile);
  const startedAt = Date.now();

  const result = await openBrowserAndPoll({
    url: APPSTORE_KEYS_URL,
    promptMessage: [
      'An App Store Connect API key is needed (Users and Access → Integrations):',
      `          1. Download the key APPLE_API_KEY_ID names (each .p8 downloads ONCE), or generate one with the ${chalk.bold('Admin')} role and set APPLE_API_KEY_ID to its id`,
      `          2. I'll detect ${keyFile} in Downloads and file it into the signing tree`,
    ].join('\n'),
    label: 'the App Store Connect API keys page',
    waitMessage: `Waiting for the ${keyFile} download`,
    intervalMs: 3000,
    env,
    check: async () => {
      const modified = jetpack.inspect(download, { times: true })?.modifyTime;
      if (!modified || modified.getTime() < startedAt) {
        return { done: false };
      }
      jetpack.move(download, keyPath);
      return { done: true, result: keyPath };
    },
  });

  if (!result.success) {
    return null;
  }

  console.log(`      ${chalk.green('✓')} Filed ${chalk.cyan(keyFile)} into ${chalk.gray(dirname(keyPath))}`);
  return keyPath;
}

/**
 * Resolve the App Store Connect credentials from the environment + the
 * signing tree. Returns { skip, reason } when anything is missing — except
 * a missing .p8 on an interactive run, which gets the download rescue.
 */
async function resolveAppleSecrets(context, tree, signingRoot) {
  const { dryRun = false, env = process.env } = context.options || {};

  // The shared setup contract: an interactive run walks the App Store
  // Connect keys page and takes the three ids right here; a headless one steps
  // aside loudly, and "disable" retires the service for this brand.
  const gate = await requestServiceInput(context, serviceInputSpec('certificates'));
  if (gate) {
    return gate;
  }

  const issuerId = env.APPLE_API_ISSUER;
  const keyId = env.APPLE_API_KEY_ID;
  const teamId = env.APPLE_TEAM_ID;

  // The ONE file the key id names, as the desktop derivation reads it
  const keyFile = authKeyRel(keyId);
  let privateKeyPath = tree.find(keyFile)?.path;
  if (!privateKeyPath && canPrompt(context.options)) {
    privateKeyPath = await rescueAuthKey(tree, keyFile, { env });
  }
  if (!privateKeyPath) {
    return {
      skip: true,
      reason: `no App Store Connect API key found for APPLE_API_KEY_ID: download the .p8 from ${APPSTORE_KEYS_URL} and save it as ${tree.path(keyFile)}`,
    };
  }

  let certificatePassword = env.CSC_KEY_PASSWORD || '';
  if (!certificatePassword) {
    if (dryRun) {
      console.log(`      ${chalk.cyan('[DRY RUN]')} Would generate CSC_KEY_PASSWORD and save it to the signing root's .env`);
    } else {
      certificatePassword = ensureCertPassword(signingRoot);
      env.CSC_KEY_PASSWORD = certificatePassword;
    }
  }

  return {
    secrets: {
      issuerId,
      keyId,
      teamId,
      privateKeyPath,
      certificatePassword,
      keychainPassword: env.APPLE_KEYCHAIN_PASSWORD || null,
    },
  };
}

module.exports.run = createServiceRunner({
  serviceDir: __dirname,
  enabled: SERVICE_SWITCHES.certificates,
  setup: async (context) => {
    if (!hasTargetOfType(context.brandConfig, 'desktop') && !hasTargetOfType(context.brandConfig, 'mobile')) {
      return { skip: true, reason: 'no desktop or mobile target' };
    }

    const tree = signingTree({ brandRoot: context.brandRoot, companyRoot: context.companyRoot });
    const signingRoot = context.companyRoot || context.brandRoot;

    // Tests inject a fake client + secrets via context
    let appleClient = context.appleClient;
    let appleSecrets = context.appleSecrets;
    if (!appleClient) {
      const resolved = await resolveAppleSecrets(context, tree, signingRoot);
      if (resolved.skip) {
        return resolved;
      }
      appleSecrets = resolved.secrets;
      appleClient = createAppleClient(appleSecrets);
    }

    return {
      appleClient,
      appleSecrets,
      tree,
      // Tests inject a recorder so the real macOS keychain is never touched
      keychainImport: context.keychainImport || importP12Files,
    };
  },
});
