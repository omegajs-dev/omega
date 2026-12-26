/**
 * The `cron` ctx extra of the backend `emulator` layer: runs a scheduled function
 * on the run's emulator, over the web, which is how Cloud Scheduler calls one.
 */
const { FUNCTIONS_REGION } = require('@omega.js/config');

/**
 * Create the cron helper for running scheduled functions
 * @param {object} config - The test config (`emulatorPorts`, `cloud.config.projectId`)
 * @returns {object} The helper
 */
function createCronHelper(config) {
  return {
    /**
     * Run a scheduled function and wait until the run has ended
     * @param {string} functionName - The function name (e.g., 'omega_cronDaily')
     * @returns {Promise<void>}
     * @throws {Error} Naming the function, when it did not answer 200
     */
    async run(functionName) {
      // The port the RUNNING emulator resolved, never the classic one. The emulator keeps a
      // schedule as an event trigger, whose address ends in the count of its trigger reloads:
      // 0, since nothing in a run turns the triggers off and on again.
      const url = `http://127.0.0.1:${config.emulatorPorts.functions}/${config.cloud.config.projectId}/${FUNCTIONS_REGION}/${functionName}-0`;
      const response = await fetch(url, { method: 'POST' });
      const body = await response.text();

      if (response.status !== 200) {
        throw new Error(`${functionName} did not run to its end: the emulator answered ${response.status}${body ? ` (${body})` : ''}`);
      }
    },
  };
}

module.exports = { createCronHelper };
