/**
 * Whether `omega test` adopts the emulator already listening on its functions
 * port or boots its own: adoption needs PROOF the listener is this project's,
 * since a bare port probe would adopt another brand's stack on the classic
 * ports. Unproven falls through to the bump path, which relocates around it.
 * Another test run's is never adopted: each run empties its database at its start.
 */
const os = require('os');
const { hubLocators } = require('./hub-locator.js');
const { stackFolders } = require('./stack-env.js');

/**
 * The project id of the emulator whose HUB is listening on `hubPort`, read
 * from the locator files firebase-tools publishes.
 *
 * A locator only counts when it claims THIS port and its pid is still alive (a
 * crashed run's leftover names a hub long gone). Two live claims on one port
 * mean a stale file with a recycled pid: ambiguous reads as unproven.
 * @param {number} hubPort - The hub port to identify.
 * @param {string} [tmpDir] - Where locators live (defaults to os.tmpdir()).
 * @returns {string|null} The project id, or null when unproven.
 */
function readHubLocatorProjectId(hubPort, tmpDir) {
  const root = tmpDir || os.tmpdir();
  // A stack omega booted publishes in a temp folder of its own, any other in the shared one
  const published = [root, ...stackFolders(root)].flatMap(hubLocators);

  const onThisPort = (origin) => {
    try {
      return Number(new URL(origin).port) === Number(hubPort);
    } catch (error) {
      return false;
    }
  };
  const claimants = new Set(published.filter(({ alive, origins }) => alive && origins.some(onThisPort)).map(({ projectId }) => projectId));

  return claimants.size === 1 ? [...claimants][0] : null;
}

/**
 * Adopt the emulator already listening on our functions port, or allocate
 * fresh ports and boot our own?
 * @param {object} evidence
 * @param {boolean} evidence.portInUse - Something is listening on the functions port.
 * @param {boolean} [evidence.ownsPortsFile] - The live ports file of this project's `npm start` publishes that port.
 * @param {boolean} [evidence.testRun] - The stack in question is another test run's.
 * @param {string|null} evidence.runningProjectId - Project id the listener reports (null when unreadable).
 * @param {string|null} evidence.expectedProjectId - Project id this run belongs to.
 * @returns {{adopt: boolean, reason: string, runningProjectId: string|null}}
 */
function decideEmulatorAdoption({ portInUse, ownsPortsFile, testRun, runningProjectId, expectedProjectId }) {
  const decision = { adopt: false, reason: 'no-emulator', runningProjectId: runningProjectId || null };

  // Ahead of the port: a test run's stack is not on the usual one, and this project's id proves nothing here
  if (testRun) {
    return { ...decision, reason: 'test-run' };
  }

  if (!portInUse) {
    return decision;
  }

  // This project's .temp/ports.json, written by OUR emulator and read only
  // while its writer is alive: proof enough, whatever its hub's locator says.
  if (ownsPortsFile) {
    return { ...decision, adopt: true, reason: 'ports-file' };
  }

  if (!runningProjectId || !expectedProjectId) {
    return { ...decision, reason: 'unidentified' };
  }

  if (runningProjectId !== expectedProjectId) {
    return { ...decision, reason: 'project-mismatch' };
  }

  return { ...decision, adopt: true, reason: 'project-match' };
}

module.exports = { decideEmulatorAdoption, readHubLocatorProjectId };
