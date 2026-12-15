/**
 * clearLockOnExit(child), with lockFolderOf(child) its read: the folder a started Chrome makes in the system's temp folder,
 * to notice a second copy of itself, removed once that Chrome has ended. Chrome removes
 * it only when it closes by itself, so a killed one leaves it behind. The profile's
 * `SingletonSocket` link names this Chrome's folder alone, so no other Chrome's is touched.
 */
const fs = require('node:fs');
const path = require('node:path');

const USER_DATA_SWITCH = '--user-data-dir=';
const SOCKET_LINK = 'SingletonSocket';

/**
 * The lock folder a started Chrome's profile names, read through its socket link.
 * @param {import('node:child_process').ChildProcess} child - The started Chrome.
 * @returns {string|null} The folder, or null with no profile switch or no link (Windows makes none).
 */
function lockFolderOf(child) {
  const profileSwitch = child.spawnargs.find((arg) => arg.startsWith(USER_DATA_SWITCH));
  if (!profileSwitch) {
    return null;
  }

  try {
    const socket = fs.readlinkSync(path.join(profileSwitch.slice(USER_DATA_SWITCH.length), SOCKET_LINK));
    return path.dirname(socket);
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'EINVAL') {
      return null;
    }
    throw error;
  }
}

/**
 * Remove a started Chrome's lock folder once its process has ended, or as this process
 * exits. Read right after the launch: the profile holding the link goes at the close.
 * A read that fails ends the Chrome, then throws.
 * @param {import('node:child_process').ChildProcess} child - The started Chrome.
 * @returns {string|null} The folder it will remove, or null where there is none.
 */
function clearLockOnExit(child) {
  let folder;
  try {
    folder = lockFolderOf(child);
  } catch (error) {
    // Ended before the error goes up, so a failed read never leaves a Chrome running.
    child.kill('SIGKILL');
    throw error;
  }
  if (!folder) {
    return null;
  }

  const clear = () => fs.rmSync(folder, { recursive: true, force: true });
  if (child.exitCode !== null || child.signalCode !== null) {
    clear();
    return folder;
  }

  process.once('exit', clear);
  child.once('exit', () => {
    process.removeListener('exit', clear);
    clear();
  });
  return folder;
}

module.exports = { clearLockOnExit, lockFolderOf };
