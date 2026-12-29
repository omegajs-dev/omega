const path = require('path');
const jetpack = require('fs-jetpack');
const { loadEmulatorPorts } = require('./setup-tests/emulator-config');
const { pointAtEmulator } = require('../../test/emulator-admin.js');
const { resolveProjectId } = require('../utils/project-id');
const { resolveServiceAccountPath, SERVICE_ACCOUNT_FILE } = require('@omega.js/devkit/service-account');

/**
 * Initialize firebase-admin for CLI commands.
 *
 * @param {object} options
 * @param {string} options.firebaseProjectPath - Project root (from main.firebaseProjectPath)
 * @param {boolean} options.emulator - Whether to target the local emulator
 * @param {object} [options.env] - The environment the .env cascade is loaded into (default: process.env)
 * @returns {Promise<{ admin: object, projectId: string }>}
 */
async function initFirebase({ firebaseProjectPath, emulator, env = process.env }) {
  // Load the .env cascade so env vars like GCLOUD_PROJECT are available
  require('@omega.js/config').loadEnv(firebaseProjectPath, { env });

  if (emulator) {
    // A running emulator's published map wins (it may have bumped);
    // otherwise firebase.json/classic values.
    const { readRunningPorts } = require('@omega.js/config');
    const emulatorPorts = { ...loadEmulatorPorts(firebaseProjectPath), ...(readRunningPorts(firebaseProjectPath) || {}) };
    const projectId = resolveProjectId(firebaseProjectPath, { env });

    // An app of emulatorAdmin's own: one already open in this process may be bound to the live project
    return { admin: await pointAtEmulator(projectId, emulatorPorts), projectId };
  }

  // Resolve firebase-admin the way Node does from the target root: deps live
  // on the ONE target manifest (src/dist pillar) and hoist to the target/brand/
  // monorepo node_modules; a legacy dist/node_modules still resolves too.
  const { createRequire } = require('node:module');
  const targetRequire = createRequire(path.join(firebaseProjectPath, 'package.json'));
  const admin = targetRequire('firebase-admin');

  // Already initialized
  if (admin.apps.length > 0) {
    const projectId = admin.apps[0].options.projectId || 'unknown';
    return { admin, projectId };
  }

  // Production: use the authored service-account chain (target root → brand secrets)
  const serviceAccountPath = resolveServiceAccountPath(firebaseProjectPath);
  if (!serviceAccountPath) {
    throw new Error(
      `Missing ${SERVICE_ACCOUNT_FILE} (target root or the brand's .omega/secrets/)\n`
      + `  Download it from Firebase Console > Project Settings > Service Accounts`,
    );
  }

  const serviceAccount = JSON.parse(jetpack.read(serviceAccountPath));
  const projectId = serviceAccount.project_id;

  admin.initializeApp({
    credential: admin.credential.cert(serviceAccount),
    databaseURL: `https://${projectId}.firebaseio.com`,
  });

  return { admin, projectId };
}

module.exports = { initFirebase };
