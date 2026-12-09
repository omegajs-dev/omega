/**
 * Whether `omega test` adopts the emulator already listening on its functions
 * port or boots its own: adoption needs PROOF the listener is this project's,
 * since a bare port probe would adopt another brand's stack on the classic
 * ports. Unproven falls through to the bump path, which relocates around it.
 */
const os = require('os');
const path = require('path');
const jetpack = require('fs-jetpack');
const { isAlive } = require('@omega.js/devkit/process-tree');

// Where a running hub publishes WHO it is: firebase-tools writes
// `${os.tmpdir()}/hub-<projectId>.json` ({version, origins, pid}) for the life
// of the stack. The file name IS the identity: the hub's own `GET /emulators` carries no project id.
const HUB_LOCATOR_PREFIX = 'hub-';
const HUB_LOCATOR_SUFFIX = '.json';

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
  const dir = tmpDir || os.tmpdir();
  const claimants = new Set();

  for (const name of jetpack.list(dir) || []) {
    if (!name.startsWith(HUB_LOCATOR_PREFIX) || !name.endsWith(HUB_LOCATOR_SUFFIX)) {
      continue;
    }

    const projectId = name.slice(HUB_LOCATOR_PREFIX.length, -HUB_LOCATOR_SUFFIX.length);
    if (!projectId) {
      continue;
    }

    let locator;
    try {
      locator = jetpack.read(path.join(dir, name), 'json');
    } catch (error) {
      continue; // Not a locator, or half-written
    }

    const onThisPort = (locator?.origins || []).some((origin) => {
      try {
        return Number(new URL(origin).port) === Number(hubPort);
      } catch (error) {
        return false;
      }
    });

    // A pid of 0 or 1 is never a hub's, and signalling 0 would test this process's own group
    const pid = Number(locator.pid);
    if (onThisPort && Number.isInteger(pid) && pid > 1 && isAlive(pid)) {
      claimants.add(projectId);
    }
  }

  return claimants.size === 1 ? [...claimants][0] : null;
}

/**
 * Adopt the emulator already listening on our functions port, or allocate
 * fresh ports and boot our own?
 * @param {object} evidence
 * @param {boolean} evidence.portInUse - Something is listening on the functions port.
 * @param {boolean} [evidence.ownsPortsFile] - This project's own live ports file publishes that port.
 * @param {string|null} evidence.runningProjectId - Project id the listener reports (null when unreadable).
 * @param {string|null} evidence.expectedProjectId - Project id this run belongs to.
 * @returns {{adopt: boolean, reason: string, runningProjectId: string|null}}
 */
function decideEmulatorAdoption({ portInUse, ownsPortsFile, runningProjectId, expectedProjectId }) {
  const decision = { adopt: false, reason: 'no-emulator', runningProjectId: runningProjectId || null };

  if (!portInUse) {
    return decision;
  }

  // This project's .temp/ports.json, written by OUR emulator and read only
  // while its writer is alive. The hub is NOT allocated by N7, so a bumped run
  // shares it with whoever booted first: this is the proof that still holds.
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
