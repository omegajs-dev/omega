/**
 * migrateTarget: the desktop leg of the brand root's `omega migrate`. It moves
 * the old mac icon folder, `config/icons/macos/`, to `config/icons/mac/`, the
 * one the icon resolver reads, through devkit's one migrate move: `due` in a
 * bare run, `changed` under `execute`, and refused in both modes when the new
 * folder is already there.
 */
const { migrateMove } = require('@omega.js/devkit/migrate-move');

/**
 * @param {string} targetDir - the desktop target's root
 * @param {object} [options]
 * @param {boolean} [options.execute] - convert (default: report only)
 * @returns {{ due: string[], changed: string[], errors: string[] }}
 */
function migrateTarget(targetDir, options = {}) {
  const result = { due: [], changed: [], errors: [] };

  const move = migrateMove({ root: targetDir, from: 'config/icons/macos', to: 'config/icons/mac', execute: options.execute === true });
  if (move) result[move.kind].push(move.line);

  return result;
}

module.exports = { migrateTarget };
