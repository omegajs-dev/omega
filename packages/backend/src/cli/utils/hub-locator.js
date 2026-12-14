/**
 * The locator file a running emulator hub publishes: firebase-tools writes
 * `hub-<projectId>.json` ({version, origins, pid}) in its temp folder for the
 * life of the stack. The file name IS the identity: the hub's own
 * `GET /emulators` carries no project id.
 */
const path = require('path');
const jetpack = require('fs-jetpack');
const { isAlive } = require('@omega.js/devkit/process-tree');

const HUB_LOCATOR = /^hub-(.+)\.json$/;

/**
 * Every locator in one folder.
 * @param {string} dir - The folder; a missing one holds none.
 * @returns {Array<{projectId: string, origins: string[], pid: number|null, alive: boolean}>} `pid` is null for a
 *   file that names none or could not be read, half-written say; `alive` is whether that pid still runs.
 */
function hubLocators(dir) {
  return (jetpack.list(dir) || []).filter((name) => HUB_LOCATOR.test(name)).map((name) => {
    let locator = null;
    try {
      locator = jetpack.read(path.join(dir, name), 'json');
    } catch (error) { /* not a locator, or half-written */ }

    // A pid of 0 or 1 is never a hub's, and signalling 0 would test this process's own group
    const named = Number(locator?.pid);
    const pid = Number.isInteger(named) && named > 1 ? named : null;
    return { projectId: name.match(HUB_LOCATOR)[1], origins: locator?.origins || [], pid, alive: pid !== null && isAlive(pid) };
  });
}

module.exports = { hubLocators };
