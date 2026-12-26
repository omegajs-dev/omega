/**
 * spec-flip: one run's flip of a brand's @omega.js specs, `omega i local` and `omega i live` alike. Every
 * spec flips before the one install, so an install that fails puts back each file that still holds what the
 * run left in it (put-back.js): a half-flipped tree is a quiet git-dirty diff someone could commit.
 */
const path = require('path');
const jetpack = require('fs-jetpack');
const { safeInstall } = require('./safe-install');
const { writeJson } = require('./write-json');
const { putBackFile, textOf } = require('./put-back');

/**
 * The targets of a flip, each manifest read ahead of the first write: one that cannot be read
 * would hold no spec to flip, and stay behind the others.
 * @param {string[]} targets - Their folders.
 * @returns {string[]} The same folders.
 * @throws {Error} Naming the manifest and the reason.
 */
function readableTargets(targets) {
  for (const dir of targets) jetpack.read(path.join(dir, 'package.json'), 'json');
  return targets;
}

/**
 * Start a flip. Nothing is written yet.
 * @param {string} installRoot - The brand root (or standalone target).
 * @param {object} options - `logger` (log/warn, silent when omitted), and `env`, what npm runs in and is found on.
 * @returns {{ set: function(object, string): void, install: function(function=): Promise<string> }} `set` writes the new
 *   spec of one entry (`{ dir, name, dev }`) in its manifest; `install` runs what it is handed, then the install.
 */
function specFlip(installRoot, { logger, env }) {
  const lockPath = path.join(installRoot, 'package-lock.json');
  const files = new Map();
  const flips = [];

  const set = ({ dir, name, dev }, spec) => {
    const file = path.join(dir, 'package.json');
    const held = textOf(file);
    const pkg = JSON.parse(held);
    const block = dev ? 'devDependencies' : 'dependencies';
    pkg[block][name] = spec;
    writeJson(file, pkg);
    files.set(file, { original: files.get(file)?.original ?? held, left: textOf(file) });
    flips.push({ place: path.relative(installRoot, dir).split(path.sep).join('/'), block, name, spec });
  };

  // npm saves its lock ahead of the brand's own install scripts, so one of those can fail an install with
  // it in place. It holds every flipped spec; what a person saved holds anything, JSON or not.
  const isLockOfNpm = (held) => {
    try {
      const { packages } = JSON.parse(held);
      return flips.every(({ place, block, name, spec }) => packages[place][block][name] === spec);
    } catch (e) {
      return false;
    }
  };

  const undo = () => {
    let changed = 'what this run changed';
    for (const [file, { original, left }] of files) {
      const isOurs = (held) => held === left || (file === lockPath && isLockOfNpm(held));
      if (putBackFile(file, { original, isOurs })) continue;

      changed = 'the rest of what this run changed';
      logger && logger.warn(`${path.relative(installRoot, file)} was saved while npm ran, so it stays as it is now. Its @omega.js entries may be this run's: check them before you commit it.`);
    }
    logger && logger.warn(`The install failed, so ${changed} is back as it was.`);
  };

  const install = async (ahead = () => {}) => {
    const original = textOf(lockPath);
    try {
      ahead();
      files.set(lockPath, { original, left: textOf(lockPath) });
      return await safeInstall('npm install', { log: true, config: { cwd: installRoot }, env });
    } catch (error) {
      // No spec flipped: the run wrote nothing, and npm's lock is as true as the manifests it read
      if (flips.length > 0) undo();
      throw error;
    }
  };

  return { set, install };
}

module.exports = { readableTargets, specFlip };
