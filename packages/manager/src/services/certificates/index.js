/**
 * Certificates service: Apple signing certificates, bundle IDs and provisioning
 * profiles for brands with a desktop or mobile target.
 *
 * ONE Apple account signs everything a company ships, so the signing tree has
 * TWO tiers (@omega.js/devkit/signing-tree): a READ looks in the company tree
 * first and the brand's own second, and a WRITE lands in the company's when there
 * is one. Never lose a CSR's private key (it pairs with the issued cert), and
 * never rotate CSC_KEY_PASSWORD (it orphans every .p12). The tree's layout and
 * the env keys: docs/manager/certificates.md.
 */
const { join } = require('node:path');
const { randomBytes } = require('node:crypto');
const jetpack = require('fs-jetpack');
const chalk = require('chalk').default;
const { openBrowserAndPoll } = require('@omega.js/devkit/flows');
const { signingTree } = require('@omega.js/devkit/signing-tree');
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
 * Find the user-placed App Store Connect API key (AuthKey_*.p8) in the signing
 * tree, company tier FIRST (one Apple account per company, #892). Auto-detected
 * by prefix so no path config is needed.
 *
 * @param {object} tree - The brand's signing tree
 * @returns {string|null} - Absolute path to the .p8, or null
 */
function findAuthKey(tree) {
  for (const dir of tree.readDirs) {
    if (!jetpack.exists(dir)) {
      continue;
    }
    const p8Files = jetpack.find(dir, { matching: 'AuthKey_*.p8', recursive: false });
    if (p8Files[0]) {
      return p8Files[0];
    }
  }

  return null;
}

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
 * keys page Enter-gated and watches Downloads for a fresh AuthKey_*.p8,
 * filing it into the signing tree. Non-interactive runs keep the skip +
 * guidance contract.
 */
async function rescueAuthKey(tree, { env }) {
  const downloads = downloadsDir({ env });
  const appleDir = tree.writeDir;
  const startedAt = Date.now();

  const result = await openBrowserAndPoll({
    url: APPSTORE_KEYS_URL,
    promptMessage: [
      'An App Store Connect API key is needed (Users and Access → Integrations):',
      `          1. Generate an API key with the ${chalk.bold('Admin')} role — or download an existing one (each .p8 downloads ONCE)`,
      '          2. I\'ll detect the AuthKey_*.p8 in Downloads and file it into the signing tree',
    ].join('\n'),
    label: 'the App Store Connect API keys page',
    waitMessage: 'Waiting for the AuthKey_*.p8 download',
    intervalMs: 3000,
    env,
    check: async () => {
      for (const name of jetpack.list(downloads) || []) {
        if (!/^AuthKey_[A-Z0-9]+\.p8$/.test(name)) {
          continue;
        }
        const modified = jetpack.inspect(join(downloads, name), { times: true })?.modifyTime;
        if (!modified || modified.getTime() < startedAt) {
          continue;
        }
        jetpack.move(join(downloads, name), join(appleDir, name));
        return { done: true, result: name };
      }
      return { done: false };
    },
  });

  if (result.success) {
    console.log(`      ${chalk.green('✓')} Filed ${chalk.cyan(result.result)} into ${chalk.gray(appleDir)}`);
    return findAuthKey(tree);
  }

  return null;
}

/**
 * Resolve the App Store Connect credentials from the environment + the
 * signing tree. Returns { skip, reason } when anything is missing — except
 * a missing .p8 on an interactive run, which gets the download rescue.
 */
async function resolveAppleSecrets(context, tree, signingRoot) {
  const { dryRun = false, env = process.env } = context.options || {};

  // The shared setup contract (#608): an interactive run walks the App Store
  // Connect keys page and takes the three ids right here; a headless one steps
  // aside loudly, and "disable" retires the service for this brand.
  const gate = await requestServiceInput(context, serviceInputSpec('certificates'));
  if (gate) {
    return gate;
  }

  const issuerId = env.APPLE_API_ISSUER;
  const keyId = env.APPLE_API_KEY_ID;
  const teamId = env.APPLE_TEAM_ID;

  let privateKeyPath = findAuthKey(tree);
  if (!privateKeyPath && canPrompt(context.options)) {
    privateKeyPath = await rescueAuthKey(tree, { env });
  }
  if (!privateKeyPath) {
    return {
      skip: true,
      reason: `no App Store Connect API key found: download the .p8 from ${APPSTORE_KEYS_URL} and save it as AuthKey_<KEYID>.p8 in ${tree.writeDir}`,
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

    // One Apple account signs everything a company ships: a brand of a company
    // READS the company tree first and WRITES into it; standalone brands keep
    // it brand-local (and the material moves when a company is born)
    const tree = signingTree({ brandRoot: context.brandRoot, companyRoot: context.companyRoot || null });
    const signingRoot = context.companyRoot || context.brandRoot;
    const appleDir = tree.writeDir;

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
      appleDir,
      tree,
      // Tests inject a recorder so the real macOS keychain is never touched
      keychainImport: context.keychainImport || importP12Files,
    };
  },
});
