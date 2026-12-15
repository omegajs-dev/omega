// The ONE translation of Node's platform word into OMEGA's: `mac`, `windows`, `linux`, the
// words of the config, the icon dirs, the workflow input and the download links.
//
// For the places that turn the OS into a NAME, such as a directory or a reported platform.
// A bare OS branch (`if (process.platform === 'darwin')`) needs no translation and stays.

// Node's process.platform → OMEGA's word. Electron runs on exactly these three.
const NODE_PLATFORMS = {
  darwin: 'mac',
  win32: 'windows',
  linux: 'linux',
};

/**
 * This machine's platform in OMEGA's vocabulary.
 *
 * @param {string} [nodePlatform] - A `process.platform` value (defaults to this
 *   process's own).
 * @returns {string|null} 'mac' | 'windows' | 'linux', or null for an OS OMEGA
 *   has no word for (the caller decides whether that is fatal).
 */
function desktopPlatform(nodePlatform = process.platform) {
  return NODE_PLATFORMS[nodePlatform] || null;
}

module.exports = { desktopPlatform, NODE_PLATFORMS };
