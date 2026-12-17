/**
 * The Chromium switch that keeps a test run's browser off the network: every Chrome an
 * extension run launches and every Electron a desktop run launches takes it on a normal
 * run, and none under `--extended`, which is for real services.
 */

// A normal run's browser resolves no host but this machine, whatever its page points at.
const OFFLINE_ARGS = ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost'];

/**
 * The switches every browser launch of one run adds: OFFLINE_ARGS, none in extended mode.
 * @param {object} env - The run's environment, naming TEST_EXTENDED_MODE.
 * @returns {string[]} The switches.
 */
function chromeArgs(env) {
  return env.TEST_EXTENDED_MODE ? [] : OFFLINE_ARGS;
}

module.exports = { OFFLINE_ARGS, chromeArgs };
