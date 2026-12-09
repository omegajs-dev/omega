/**
 * The Realtime Database emulator's URL for a project, the one the Functions
 * runtime gets from firebase-tools: a demo project's namespace names the
 * project, any other its default instance (emulator/adminSdkConfig.js).
 */
const { CLASSIC_PORTS, isDemoProject } = require('@omega.js/config');

/**
 * @param {string} projectId - The project.
 * @param {number|null} [port] - The database emulator's port (its classic one when none).
 * @returns {string} `http://127.0.0.1:<port>/?ns=<namespace>`
 */
function emulatorDatabaseUrl(projectId, port) {
  const namespace = isDemoProject(projectId) ? projectId : `${projectId}-default-rtdb`;
  return `http://127.0.0.1:${port || CLASSIC_PORTS.database}/?ns=${namespace}`;
}

module.exports = { emulatorDatabaseUrl };
