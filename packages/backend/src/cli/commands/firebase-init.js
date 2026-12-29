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
 * @param {object} [options.env] - The environment the .env cascade is loaded into, and whose OMEGA_<NAME>_PORT name
 *   the emulator (default: process.env)
 * @returns {Promise<{ admin: object, projectId: string }>}
 */
async function initFirebase({ firebaseProjectPath, emulator, env = process.env }) {
  // Load the .env cascade so env vars like GCLOUD_PROJECT are available
  require('@omega.js/config').loadEnv(firebaseProjectPath, { env });

  if (emulator) {
    // The usual ports, then the published map of a running emulator (it may have bumped), then
    // the ports this command was started with, which name one stack of several
    const { readRunningPorts, envPorts } = require('@omega.js/config');
    const emulatorPorts = { ...loadEmulatorPorts(firebaseProjectPath), ...readRunningPorts(firebaseProjectPath), ...envPorts({ env }) };
    const projectId = resolveProjectId(firebaseProjectPath, { env });

    // An app of emulatorAdmin's own: one already open in this process may be bound to the live project
    return { admin: await pointAtEmulator(projectId, emulatorPorts), projectId };
  }

  // The framework's own copy, whose classes helpers/firestore-json.js knows a time by. Loaded here:
  // every verb loads this file, and firebase-admin is a peer a fresh target may lack
  const admin = require('firebase-admin');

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
